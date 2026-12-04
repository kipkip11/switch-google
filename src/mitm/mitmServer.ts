import * as https from 'https';
import * as tls from 'tls';
import * as dns from 'dns';
import { IncomingMessage, ServerResponse } from 'http';
import { CertManager } from './certManager';
import { DnsManager } from './dnsManager';
import { ProfileManager } from '../profiles/manager';
import { AccountRotator } from '../profiles/rotator';
import { ModelFallbackManager, normalizeDisplayModel, resolveUpstreamModel } from '../services/modelFallback';
import { SmartRouter } from '../services/smartRouter';
import { usageTracker } from '../usage/tracker';

export const MANAGEMENT_ENDPOINTS = [
  '/v1internal:loadCodeAssist',
  '/v1internal:fetchUserInfo',
  '/v1internal:fetchAvailableModels',
  '/v1internal:listExperiments',
  '/v1internal:retrieveUserQuota',
  '/v1internal:recordFeedback'
];

export const ALLOWED_DIRECT_LINK_MODELS = [
  'ide-default',
  'smart-routing',
  'gemini-3-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-neon-high',
  'gemini-4-neon-medium',
  'gemini-4-hydrogen-high',
  'gemini-4-carbon-high',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'claude-sonnet-5-5-high',
  'claude-3-7-sonnet',
  'claude-3-5-sonnet'
];

/**
 * Kiểm tra xem model có phải là model native hợp lệ trên Google CloudCode (cloudcode-pa.googleapis.com) hay không.
 * Lọc bỏ 100% các model bên thứ 3 (OpenRouter, Baidu Ernie, DeepSeek, OpenAI GPT, Qwen, Llama, Mistral...).
 */
export function isCloudCodeNativeModel(model: string): boolean {
  if (!model || typeof model !== 'string') return false;
  const m = model.trim().toLowerCase();
  if (!m) return false;
  if (
    m.includes('/') ||
    m.includes(':free') ||
    m.includes('deepseek') ||
    m.includes('ernie') ||
    m.includes('baidu') ||
    m.includes('openrouter') ||
    m.includes('gpt-') ||
    m.startsWith('o1') ||
    m.startsWith('o3') ||
    m.includes('qwen') ||
    m.includes('llama') ||
    m.includes('mistral') ||
    m.includes('grok')
  ) {
    return false;
  }
  return m.startsWith('gemini-') || m.startsWith('claude-') || m === 'flash' || m === 'argon';
}

export function formatGoogleRpcError(statusCode: number, message: string, statusText?: string): string {
  const defaultStatusMap: Record<number, string> = {
    400: 'INVALID_ARGUMENT',
    401: 'UNAUTHENTICATED',
    403: 'PERMISSION_DENIED',
    404: 'NOT_FOUND',
    429: 'RESOURCE_EXHAUSTED',
    500: 'INTERNAL',
    502: 'UNAVAILABLE',
    503: 'UNAVAILABLE',
    504: 'DEADLINE_EXCEEDED'
  };
  const resolvedStatus = statusText || defaultStatusMap[statusCode] || 'INTERNAL';
  return JSON.stringify({
    error: {
      code: statusCode,
      message: message || 'Fast-Pipe upstream error',
      status: resolvedStatus,
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
          reason: 'SWITCH_GOOGLE_MITM_ERROR',
          domain: 'switch-google.local'
        }
      ]
    }
  });
}

export class MitmServer {
  private static instance: MitmServer | null = null;
  private server: https.Server | null = null;
  private isRunning: boolean = false;
  private port: number = 443;
  private certCache: Map<string, tls.SecureContext> = new Map();
  private upstreamAgent: https.Agent = new https.Agent({ keepAlive: true, maxSockets: 50 });
  private upstreamDnsCache: Map<string, { addresses: string[]; expiresAt: number }> = new Map();
  private static readonly DNS_CACHE_TTL_MS = 300_000;
  private httpsRequest: typeof https.request = https.request;

  public setHttpsRequestForTesting(customRequest: typeof https.request): void {
    this.httpsRequest = customRequest;
  }

  public resetHttpsRequestForTesting(): void {
    this.httpsRequest = https.request;
  }

  private constructor(
    private profileManager: ProfileManager,
    private rotator: AccountRotator
  ) {}

  public static getInstance(profileManager?: ProfileManager, rotator?: AccountRotator): MitmServer {
    if (!MitmServer.instance) {
      if (!profileManager || !rotator) {
        throw new Error('ProfileManager and AccountRotator required to initialize MitmServer');
      }
      MitmServer.instance = new MitmServer(profileManager, rotator);
    } else if (profileManager && rotator) {
      MitmServer.instance.profileManager = profileManager;
      MitmServer.instance.rotator = rotator;
    }
    return MitmServer.instance;
  }

  public getDirectLinkModel(): string {
    return this.profileManager.getDirectLinkModel();
  }

  public setDirectLinkModel(model: string): string {
    return this.profileManager.setDirectLinkModel(model);
  }

  public getEffectiveDirectLinkModel(): string {
    const mode = this.getDirectLinkModel();
    if (mode.startsWith('combo:')) {
      const comboId = mode.slice(6);
      const combo = this.profileManager.getCombos().find((c) => c.id === comboId);
      if (combo) {
        return `Combo: ${combo.name} (${combo.activeModel || combo.models[0] || combo.strategy})`;
      }
    }
    if (mode !== 'ide-default') {
      return mode;
    }
    return 'ide-default (Theo Antigravity IDE)';
  }

  public getStatus(): {
    running: boolean;
    port: number;
    certTrusted: boolean;
    isFallback: boolean;
    directLinkModel: string;
    effectiveModel: string;
  } {
    return {
      running: this.isRunning,
      port: this.port,
      certTrusted: CertManager.isCertTrusted(),
      isFallback: this.port !== 443,
      directLinkModel: this.getDirectLinkModel(),
      effectiveModel: this.getEffectiveDirectLinkModel()
    };
  }

  public getActivePort(): number {
    return this.port;
  }

  public async start(port = 443): Promise<void> {
    if (this.isRunning) return;
    this.port = port;

    const rootCA = CertManager.ensureRootCA();

    const options: https.ServerOptions = {
      key: rootCA.key,
      cert: rootCA.cert,
      SNICallback: (servername: string, cb: (err: Error | null, ctx?: tls.SecureContext) => void) => {
        try {
          if (this.certCache.has(servername)) {
            return cb(null, this.certCache.get(servername));
          }
          const domainCert = CertManager.getCertForDomain(servername);
          const ctx = tls.createSecureContext({
            key: domainCert.key,
            cert: `${domainCert.cert.toString('utf8')}\n${rootCA.cert.toString('utf8')}`
          });
          this.certCache.set(servername, ctx);
          cb(null, ctx);
        } catch (e: any) {
          cb(e);
        }
      }
    };

    this.server = https.createServer(options, (req: IncomingMessage, res: ServerResponse) => {
      this.handleFastPipe(req, res);
    });

    const tryListen = (listenPort: number): Promise<void> => {
      return new Promise((resolve, reject) => {
        const onError = (err: any) => {
          this.server!.removeListener('listening', onListening);
          if ((err.code === 'EACCES' || err.code === 'EADDRINUSE') && listenPort === 443) {
            console.warn(`[MitmServer] Cổng 443 không khả dụng (${err.code}). Tự động fallback sang cổng 8443...`);
            this.port = 8443;
            tryListen(8443).then(resolve).catch(reject);
            return;
          }
          this.isRunning = false;
          reject(err);
        };

        const onListening = () => {
          this.server!.removeListener('error', onError);
          this.isRunning = true;
          this.port = listenPort;
          console.log(`[MitmServer] Fast-Pipe MITM Server đang lắng nghe tại 127.0.0.1:${this.port}`);
          resolve();
        };

        this.server!.once('error', onError);
        this.server!.once('listening', onListening);
        this.server!.listen(listenPort, '127.0.0.1');
      });
    };

    await tryListen(this.port);

    // MAC-22: Chỉ tiêm cấu hình IDE / cert.pem / Keychain SAU KHI tryListen() thành công
    try {
      CertManager.injectAntigravityIdeSettings();
      CertManager.syncSystemSslCertPem();
      this.profileManager.exportActiveSessionToAntigravityKeychain();
    } catch (_) {}
  }

  public restoreNativeAntigravityState(): {
    dns: ReturnType<typeof DnsManager.disable>;
    settings: ReturnType<typeof CertManager.removeAntigravityIdeSettings>;
    systemCertPem: ReturnType<typeof CertManager.removeSystemSslCertPem>;
    keychain: ReturnType<ProfileManager['restoreAntigravityKeychain']>;
    needsSudo: boolean;
    restoreCommand: string;
    fullyRestored: boolean;
  } {
    const dns = DnsManager.disable();
    const settings = CertManager.removeAntigravityIdeSettings();
    const systemCertPem = CertManager.removeSystemSslCertPem();
    const keychain = this.profileManager.restoreAntigravityKeychain();

    const commands: string[] = [];
    if (!dns.removed && dns.command) commands.push(dns.command);
    if (!systemCertPem.removed && systemCertPem.needsSudo && systemCertPem.command) {
      commands.push(systemCertPem.command);
    }

    const needsSudo = Boolean(
      (!dns.removed && dns.needsSudo) ||
      (!systemCertPem.removed && systemCertPem.needsSudo)
    );
    const restoreCommand = commands.join(' && ');
    const fullyRestored =
      dns.removed && settings.restored && systemCertPem.removed && keychain.restored;

    return {
      dns,
      settings,
      systemCertPem,
      keychain,
      needsSudo,
      restoreCommand,
      fullyRestored
    };
  }

  public stop(): Promise<void> {
    return new Promise((resolve) => {
      const finalize = () => {
        this.isRunning = false;
        try {
          this.restoreNativeAntigravityState();
        } catch (_) {}
        resolve();
      };

      if (this.server && this.isRunning) {
        this.server.close(() => {
          finalize();
        });
      } else {
        finalize();
      }
    });
  }

  private resolveTargetHost(req: IncomingMessage): string {
    const rawHost = (req.headers.host || 'cloudcode-pa.googleapis.com').split(':')[0].trim().toLowerCase();
    return rawHost === 'daily-cloudcode-pa.googleapis.com'
      ? 'daily-cloudcode-pa.googleapis.com'
      : 'cloudcode-pa.googleapis.com';
  }

  private isGenerationEndpoint(urlPath: string): boolean {
    if (!urlPath) return false;
    if (MANAGEMENT_ENDPOINTS.some((ep) => urlPath.includes(ep))) {
      return false;
    }
    return urlPath.includes('streamGenerateContent') || urlPath.includes('generateContent');
  }

  public createUpstreamLookup(customResolver?: { resolve4: (hostname: string, cb: (err: any, addresses: string[]) => void) => void }) {
    return (hostname: string, opts: any, cb?: (err: any, address?: any, family?: number) => void) => {
      const callback = typeof opts === 'function' ? opts : cb;
      const isAll = typeof opts === 'object' && opts?.all;
      const now = Date.now();
      const cached = this.upstreamDnsCache.get(hostname);

      const deliver = (addresses: string[]) => {
        const ip = addresses[Math.floor(Math.random() * addresses.length)];
        if (isAll) {
          callback!(null, [{ address: ip, family: 4 }]);
        } else {
          callback!(null, ip, 4);
        }
      };

      const fetchAndCache = (notifyCallback: boolean) => {
        const resolver = customResolver || (() => {
          const r = new dns.Resolver();
          r.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
          return r;
        })();

        resolver.resolve4(hostname, (err, addresses) => {
          if (!err && addresses && addresses.length > 0) {
            this.upstreamDnsCache.set(hostname, {
              addresses,
              expiresAt: Date.now() + MitmServer.DNS_CACHE_TTL_MS
            });
            if (notifyCallback) {
              deliver(addresses);
            }
            return;
          }
          if (notifyCallback) {
            if (cached && cached.addresses.length > 0) {
              deliver(cached.addresses);
            } else {
              callback!(err || new Error(`Cannot resolve upstream IP for ${hostname}`));
            }
          }
        });
      };

      if (cached && cached.addresses.length > 0) {
        if (now < cached.expiresAt) {
          return deliver(cached.addresses);
        }
        // Stale-while-revalidate: trả ngay IP cache và làm mới ngầm
        deliver(cached.addresses);
        fetchAndCache(false);
        return;
      }

      fetchAndCache(true);
    };
  }

  /**
   * Chọn token cố định cho các request Auth & Management (Pipeline A):
   * - Ưu tiên Active Profile nếu là loại 'oauth' hoặc 'token' và không bị isBlockedAntigravity.
   * - Nếu không, chọn cố định tài khoản 'oauth' / 'token' hợp lệ đầu tiên trong pool.
   * - Nếu pool rỗng hoặc không có tài khoản hợp lệ, trả về null để giữ nguyên header Authorization gốc từ IDE.
   */
  public async resolveStableManagementAuthHeader(
    originalAuthHeader?: string | string[]
  ): Promise<string | undefined> {
    const fallbackOriginal = Array.isArray(originalAuthHeader) ? originalAuthHeader[0] : originalAuthHeader;
    try {
      const profiles = this.profileManager.listProfiles();
      const activeName = this.profileManager.getActiveProfileName();

      let targetProfileName: string | null = null;

      if (activeName && !activeName.startsWith('ext:')) {
        const activeSummary = profiles.find((p) => p.name === activeName);
        if (
          activeSummary &&
          (activeSummary.type === 'oauth' || activeSummary.type === 'token') &&
          !activeSummary.isBlockedAntigravity
        ) {
          targetProfileName = activeSummary.name;
        }
      }

      if (!targetProfileName) {
        const firstValid = profiles.find(
          (p) => (p.type === 'oauth' || p.type === 'token') && !p.isBlockedAntigravity
        );
        if (firstValid) {
          targetProfileName = firstValid.name;
        }
      }

      if (targetProfileName) {
        const creds = await this.profileManager.getTokenForProfile(targetProfileName);
        if (
          creds &&
          (creds.type === 'oauth' || creds.type === 'token') &&
          creds.access_token &&
          creds.access_token !== 'web_session_cookie'
        ) {
          return `Bearer ${creds.access_token}`;
        }
      }
    } catch (e: any) {
      console.warn(`[MitmFastPipe] Không lấy được token cố định cho Management API (${e.message}), dùng header gốc.`);
    }

    return fallbackOriginal;
  }

  /**
   * Zero-Translation Fast-Pipe Dispatcher:
   * Phân tách rõ ràng 2 Pipeline:
   * - Pipeline A (handleManagementRequest): Passthrough 100% raw body cho Auth & Management APIs.
   * - Pipeline B (handleGenerationRequest): SmartRouter, Model Fallback & Quota Rotation cho AI Generation.
   */
  private async handleFastPipe(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const rawBodyBuffer = Buffer.concat(chunks);
      const urlPath = req.url || '/';

      if (!this.isGenerationEndpoint(urlPath)) {
        await this.handleManagementRequest(req, res, rawBodyBuffer);
      } else {
        await this.handleGenerationRequest(req, res, rawBodyBuffer);
      }
    });
  }

  /**
   * Pipeline A: Passthrough Management & Auth Pipeline
   * - Giữ nguyên 100% raw request body (KHÔNG parse/chèn trường "model").
   * - Giữ nguyên target host theo đúng header gốc (cloudcode-pa.googleapis.com hoặc daily-cloudcode-pa.googleapis.com).
   * - Sử dụng token cố định (Active Profile hoặc OAuth/Token hợp lệ đầu tiên, hoặc fallback nguyên vẹn header gốc).
   */
  private async handleManagementRequest(
    req: IncomingMessage,
    res: ServerResponse,
    rawBodyBuffer: Buffer
  ): Promise<void> {
    const targetHost = this.resolveTargetHost(req);
    const targetPath = req.url || '/';

    const upstreamHeaders: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!v) continue;
      const lk = k.toLowerCase();
      if (lk === 'host' || lk === 'connection' || lk === 'content-length') continue;
      upstreamHeaders[k] = v;
    }

    const resolvedAuth = await this.resolveStableManagementAuthHeader(req.headers['authorization']);
    if (resolvedAuth) {
      upstreamHeaders['authorization'] = resolvedAuth;
    }

    upstreamHeaders['host'] = targetHost;
    upstreamHeaders['content-length'] = String(rawBodyBuffer.length);

    return new Promise<void>((resolve) => {
      const proxyReq = https.request(
        {
          host: targetHost,
          port: 443,
          path: targetPath,
          method: req.method || 'POST',
          headers: upstreamHeaders,
          lookup: this.createUpstreamLookup() as any,
          agent: this.upstreamAgent
        },
        (proxyRes) => {
          const statusCode = proxyRes.statusCode || 200;
          const resHeaders: Record<string, any> = {};
          for (const [hk, hv] of Object.entries(proxyRes.headers)) {
            if (hv) resHeaders[hk] = hv;
          }
          res.writeHead(statusCode, resHeaders);
          proxyRes.pipe(res);
          proxyRes.on('end', () => resolve());
        }
      );

      proxyReq.on('error', (err: any) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
        }
        res.end(formatGoogleRpcError(502, err.message || 'Upstream connection failed', 'UNAVAILABLE'));
        resolve();
      });

      proxyReq.end(rawBodyBuffer);
    });
  }

  /**
   * Tính toán chuỗi model candidates cho Pipeline B theo cấu hình direct_link_model:
   * - Chỉ cho phép các model native hợp lệ trên Google CloudCode (isCloudCodeNativeModel).
   * - Khi directLinkModel === 'ide-default': Giữ nguyên 100% originalModel từ Antigravity IDE làm candidate số 1 (index 0),
   *   TUYỆT ĐỐI KHÔNG bị activeSystemCombo của OpenAI Gateway ghi đè.
   * - Khi directLinkModel là smart-routing, combo:<id>, hoặc model đơn lẻ: Lọc qua isCloudCodeNativeModel và luôn nối
   *   originalModel của IDE ở cuối chuỗi làm chốt cứu sinh.
   */
  public resolveGenerationModelCandidates(parsedBody: any): {
    modelCandidates: string[];
    activeCombo: any;
  } {
    const rawOriginalModel = parsedBody?.model || 'gemini-3-flash';
    const originalModel = isCloudCodeNativeModel(rawOriginalModel)
      ? rawOriginalModel
      : 'gemini-3-flash';
    const fallbackMgr = new ModelFallbackManager(this.profileManager);
    const directLinkModel = this.getDirectLinkModel();

    const sanitizeCandidates = (list: string[]): string[] => {
      const valid = list
        .filter((m) => isCloudCodeNativeModel(m))
        .map((m) => resolveUpstreamModel(m))
        .filter((m) => isCloudCodeNativeModel(m));
      // Luôn đảm bảo originalModel của IDE nằm trong danh sách (ưu tiên giữ tên gốc của IDE nếu hợp lệ)
      if (isCloudCodeNativeModel(rawOriginalModel) && !valid.includes(rawOriginalModel)) {
        valid.push(rawOriginalModel);
      }
      if (valid.length === 0) {
        valid.push(originalModel, 'gemini-3-flash');
      }
      return Array.from(new Set(valid));
    };

    const applyComboStrategy = (combo: any): string[] => {
      const cloudCodeModels = (combo.models || []).filter((m: string) => isCloudCodeNativeModel(m));
      if (cloudCodeModels.length === 0) {
        return sanitizeCandidates([originalModel, ...fallbackMgr.getUpstreamFallbackChain(originalModel)]);
      }

      if (combo.strategy === 'smart-routing') {
        const contentsOrMessages = parsedBody?.contents || parsedBody?.messages || parsedBody?.request?.contents || [];
        const tools = parsedBody?.tools || parsedBody?.request?.tools || [];
        const analysis = SmartRouter.calculateComplexity(contentsOrMessages, tools);
        console.log(`[MitmFastPipe] 🧠 SmartRouter phân tích: isComplex=${analysis.isComplex}, score=${analysis.score} (${analysis.reason})`);
        const prioritized = SmartRouter.prioritizeModels(cloudCodeModels, analysis.isComplex);

        let orderedModels = prioritized;
        if (combo.activeModel && cloudCodeModels.includes(combo.activeModel)) {
          const isChosenSmart = SmartRouter.isSmartModel(combo.activeModel);
          const isChosenFast = SmartRouter.isFastModel(combo.activeModel);
          if ((analysis.isComplex && isChosenSmart) || (!analysis.isComplex && isChosenFast)) {
            orderedModels = [combo.activeModel, ...prioritized.filter((m) => m !== combo.activeModel)];
          }
        }
        const candidates = sanitizeCandidates(orderedModels);
        console.log(`[MitmFastPipe] ⚡ Áp dụng Smart-Routing [${combo.name}]: Model ưu tiên hàng đầu [${orderedModels[0]}] -> ${candidates[0]}`);
        return candidates;
      }

      const chosen =
        combo.activeModel && isCloudCodeNativeModel(combo.activeModel)
          ? combo.activeModel
          : cloudCodeModels[0];
      const otherModels = cloudCodeModels.filter((m: string) => m !== chosen);
      const candidates = sanitizeCandidates([chosen, ...otherModels]);
      console.log(`[MitmFastPipe] ⚡ Áp dụng Combo [${combo.name}]: Model đã chọn [${chosen}] (${candidates[0]})`);
      return candidates;
    };

    if (directLinkModel && directLinkModel !== 'ide-default') {
      if (directLinkModel === 'smart-routing') {
        const contentsOrMessages = parsedBody?.contents || parsedBody?.messages || parsedBody?.request?.contents || [];
        const tools = parsedBody?.tools || parsedBody?.request?.tools || [];
        const analysis = SmartRouter.calculateComplexity(contentsOrMessages, tools);
        const defaultPool = ['gemini-3-flash', 'gemini-4-neon-high', 'claude-sonnet-5-5-high'];
        const prioritized = SmartRouter.prioritizeModels(defaultPool, analysis.isComplex);
        const candidates = sanitizeCandidates(prioritized);
        console.log(`[MitmFastPipe] 🧠 Direct Link Smart-Routing: isComplex=${analysis.isComplex}, score=${analysis.score} -> Ưu tiên [${candidates[0]}]`);
        return { modelCandidates: candidates, activeCombo: null };
      }

      if (directLinkModel.startsWith('combo:')) {
        const comboId = directLinkModel.slice(6);
        const targetCombo = this.profileManager.getCombos().find((c) => c.id === comboId);
        if (targetCombo && targetCombo.models.length > 0) {
          return { modelCandidates: applyComboStrategy(targetCombo), activeCombo: targetCombo };
        }
      }

      if (isCloudCodeNativeModel(directLinkModel)) {
        const forcedUpstream = resolveUpstreamModel(directLinkModel);
        const candidates = sanitizeCandidates(fallbackMgr.getUpstreamFallbackChain(forcedUpstream));
        console.log(`[MitmFastPipe] 🎯 Direct Link Model Override: [${directLinkModel}] -> [${candidates[0]}]`);
        return { modelCandidates: candidates, activeCombo: null };
      }
    }

    // MAC-12: Khi directLinkModel === 'ide-default', TUYỆT ĐỐI giữ nguyên originalModel của Antigravity IDE ở vị trí số 1 (index 0)
    const fallbackChain = fallbackMgr
      .getUpstreamFallbackChain(originalModel)
      .filter((m) => isCloudCodeNativeModel(m));
    const ideDefaultCandidates = Array.from(new Set([originalModel, ...fallbackChain]));
    return {
      modelCandidates: ideDefaultCandidates,
      activeCombo: null
    };
  }

  /**
   * Pipeline B: AI Generation Fast-Pipe Pipeline
   * - Áp dụng Direct Link Model Override, SmartRouter, Model Combo, Fallback Candidates và AccountRotator failover.
   * - Hỗ trợ failover tự động khi gặp HTTP 404 Not Found (MAC-13) và chốt cứu sinh Native IDE Session Fallback (MAC-15).
   */
  public async handleGenerationRequest(
    req: IncomingMessage,
    res: ServerResponse,
    rawBodyBuffer: Buffer
  ): Promise<void> {
    let parsedBody: any = null;
    try {
      parsedBody = JSON.parse(rawBodyBuffer.toString('utf8'));
    } catch (_) {}

    const originalModel = parsedBody?.model || 'gemini-3-flash';
    const { modelCandidates, activeCombo } = this.resolveGenerationModelCandidates(parsedBody);

    const targetHost = this.resolveTargetHost(req);
    const targetPath = req.url || '/v1internal:streamGenerateContent';
    let lastError: any = null;

    const sendUpstreamGenerationRequest = (
      bodyBuf: Buffer,
      authHeaderValue: string | undefined,
      profileLabel: string,
      emailLabel: string,
      modelLabel: string
    ): Promise<void> => {
      return new Promise<void>((resolve, reject) => {
        const upstreamHeaders: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (!v) continue;
          const lk = k.toLowerCase();
          if (lk === 'host' || lk === 'connection' || lk === 'content-length') continue;
          upstreamHeaders[k] = v;
        }

        if (authHeaderValue) {
          upstreamHeaders['authorization'] = authHeaderValue;
        }
        upstreamHeaders['host'] = targetHost;
        upstreamHeaders['content-length'] = String(bodyBuf.length);

        const proxyReq = this.httpsRequest(
          {
            host: targetHost,
            port: 443,
            path: targetPath,
            method: req.method || 'POST',
            headers: upstreamHeaders,
            lookup: this.createUpstreamLookup() as any,
            agent: this.upstreamAgent
          },
          (proxyRes) => {
            const reqStartTime = Date.now();
            let promptTokens = 0;
            let completionTokens = 0;
            let totalTokens = 0;
            const statusCode = proxyRes.statusCode || 200;

            if (statusCode === 429) {
              proxyRes.resume();
              return reject({ status: 429, message: 'Google CloudCode rate limit 429' });
            }

            // MAC-13: Bắt tất cả lỗi >= 400 (bao gồm cả 404 Not Found) để kích hoạt failover sang model kế tiếp
            if (statusCode >= 400) {
              const errChunks: Buffer[] = [];
              proxyRes.on('data', (c) => errChunks.push(c));
              proxyRes.on('end', () => {
                const errMsg = Buffer.concat(errChunks).toString('utf8');
                reject({ status: statusCode, message: errMsg });
              });
              return;
            }

            const resHeaders: Record<string, any> = {};
            for (const [hk, hv] of Object.entries(proxyRes.headers)) {
              if (hv) resHeaders[hk] = hv;
            }

            res.writeHead(statusCode, resHeaders);

            proxyRes.on('data', (chunk: Buffer) => {
              const str = chunk.toString('utf8');
              const pMatch = str.match(/"promptTokenCount"\s*:\s*(\d+)/);
              if (pMatch) promptTokens = parseInt(pMatch[1], 10);
              const cMatch = str.match(/"candidatesTokenCount"\s*:\s*(\d+)/);
              if (cMatch) completionTokens = parseInt(cMatch[1], 10);
              const tMatch = str.match(/"totalTokenCount"\s*:\s*(\d+)/);
              if (tMatch) totalTokens = parseInt(tMatch[1], 10);
            });

            proxyRes.pipe(res);
            proxyRes.on('end', () => {
              const latencyMs = Date.now() - reqStartTime;
              let finalTokens = totalTokens || promptTokens + completionTokens;
              if (finalTokens === 0) finalTokens = Math.max(1, Math.round(bodyBuf.length / 4));
              const displayModel = normalizeDisplayModel(modelLabel);

              usageTracker.record({
                profile: profileLabel,
                email: emailLabel,
                model: displayModel,
                virtualKey: 'direct-link',
                promptTokens,
                completionTokens,
                totalTokens: finalTokens,
                latencyMs,
                statusCode,
                stream: true
              });
              this.rotator.recordSuccess(profileLabel, finalTokens);
              if (activeCombo && activeCombo.strategy === 'smart-routing' && activeCombo.activeModel !== displayModel) {
                setImmediate(() => {
                  try {
                    this.profileManager.setActiveModelInCombo(activeCombo.id, displayModel);
                  } catch (_) {}
                });
              }
              resolve();
            });
          }
        );

        proxyReq.on('error', (e) => reject(e));
        proxyReq.end(bodyBuf);
      });
    };

    for (const targetModel of modelCandidates) {
      let currentBodyBuffer = rawBodyBuffer;
      if (parsedBody && parsedBody.model !== targetModel) {
        const modified = { ...parsedBody, model: targetModel };
        currentBodyBuffer = Buffer.from(JSON.stringify(modified), 'utf8');
        console.log(`[MitmFastPipe] 🚀 Chuyển tiếp sang model [${targetModel}] (gốc: [${originalModel}]) cho Antigravity IDE...`);
      }

      try {
        await this.rotator.executeWithFailover(async (creds) => {
          // MAC-15: Chỉ dùng OAuth/Token hợp lệ cho Google CloudCode; nếu gặp web_session_cookie hoặc api_key thì fallback về stable OAuth hoặc header gốc của IDE
          let resolvedAuthHeader: string | undefined;
          if (
            creds &&
            creds.access_token &&
            creds.access_token !== 'web_session_cookie' &&
            creds.type !== 'web_session' &&
            creds.type !== 'api_key'
          ) {
            resolvedAuthHeader = `Bearer ${creds.access_token}`;
          } else {
            resolvedAuthHeader = await this.resolveStableManagementAuthHeader(req.headers['authorization']);
          }

          await sendUpstreamGenerationRequest(
            currentBodyBuffer,
            resolvedAuthHeader,
            creds?.profile || 'ide-session',
            creds?.email || 'ide-session',
            targetModel
          );
        });

        // Thành công
        return;
      } catch (err: any) {
        lastError = err;
        // Không gọi this.rotator.clearCooldowns() để bảo vệ circuit breaker / backoff chống 429/403
        console.warn(`[MitmFastPipe] Model [${targetModel}] gặp lỗi/hết quota (${err.status || ''} ${err.message || ''}). Thử model kế tiếp...`);
      }
    }

    // MAC-15: Lượt Passthrough Cứu Sinh Cuối Cùng (Native IDE Session Fallback)
    // Nếu toàn bộ vòng lặp xoay tua tài khoản hoặc model override gặp lỗi (ví dụ 404/403 do lệch project ID),
    // thử gửi 1 lượt nguyên bản 100% rawBodyBuffer + Authorization header gốc từ Antigravity IDE.
    const rawIdeAuth = Array.isArray(req.headers['authorization'])
      ? req.headers['authorization'][0]
      : req.headers['authorization'];
    if (rawIdeAuth && !res.headersSent) {
      try {
        console.log(`[MitmFastPipe] 🛡️ Kích hoạt Native IDE Session Fallback với Authorization & model gốc [${originalModel}] của Antigravity IDE...`);
        await sendUpstreamGenerationRequest(
          rawBodyBuffer,
          rawIdeAuth,
          'ide-native-fallback',
          'ide-native',
          originalModel
        );
        return;
      } catch (fallbackErr: any) {
        lastError = fallbackErr;
      }
    }

    const finalStatus = lastError?.status || 500;
    if (!res.headersSent) {
      res.writeHead(finalStatus, { 'Content-Type': 'application/json' });
    }
    let errMsg = lastError?.message || 'Fast-Pipe upstream error';
    try {
      const parsedErr = JSON.parse(errMsg);
      if (parsedErr?.error?.code && parsedErr?.error?.message && parsedErr?.error?.status) {
        res.end(JSON.stringify(parsedErr));
        return;
      }
      if (parsedErr?.error?.message) {
        errMsg = parsedErr.error.message;
      }
    } catch (_) {}
    res.end(formatGoogleRpcError(finalStatus, errMsg));
  }
}
