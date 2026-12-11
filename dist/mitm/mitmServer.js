"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.MitmServer = exports.ALLOWED_DIRECT_LINK_MODELS = exports.MANAGEMENT_ENDPOINTS = void 0;
exports.normalizeCloudCodeModelName = normalizeCloudCodeModelName;
exports.isCloudCodeNativeModel = isCloudCodeNativeModel;
exports.formatGoogleRpcError = formatGoogleRpcError;
const https = __importStar(require("https"));
const net = __importStar(require("net"));
const tls = __importStar(require("tls"));
const dns = __importStar(require("dns"));
const certManager_1 = require("./certManager");
const dnsManager_1 = require("./dnsManager");
const portForwardManager_1 = require("./portForwardManager");
const modelFallback_1 = require("../services/modelFallback");
const smartRouter_1 = require("../services/smartRouter");
const tracker_1 = require("../usage/tracker");
exports.MANAGEMENT_ENDPOINTS = [
    '/v1internal:loadCodeAssist',
    '/v1internal:fetchUserInfo',
    '/v1internal:fetchAvailableModels',
    '/v1internal:listExperiments',
    '/v1internal:retrieveUserQuota',
    '/v1internal:recordFeedback'
];
exports.ALLOWED_DIRECT_LINK_MODELS = [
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
function normalizeCloudCodeModelName(model) {
    if (!model || typeof model !== 'string')
        return '';
    const trimmed = model.trim();
    if (/^agy::/i.test(trimmed)) {
        return trimmed.replace(/^agy::/i, '').trim();
    }
    return trimmed;
}
/**
 * Kiểm tra xem model có phải là model native hợp lệ trên Google CloudCode (cloudcode-pa.googleapis.com) hay không.
 * Lọc bỏ 100% các model bên thứ 3 (OpenRouter, Baidu Ernie, DeepSeek, OpenAI GPT, Qwen, Llama, Mistral...).
 */
function isCloudCodeNativeModel(model) {
    if (!model || typeof model !== 'string')
        return false;
    const m = normalizeCloudCodeModelName(model).toLowerCase();
    if (!m)
        return false;
    if (m.includes('/') ||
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
        m.includes('grok')) {
        return false;
    }
    return m.startsWith('gemini-') || m.startsWith('claude-') || m === 'flash' || m === 'argon';
}
function formatGoogleRpcError(statusCode, message, statusText) {
    const defaultStatusMap = {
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
class MitmServer {
    profileManager;
    rotator;
    static instance = null;
    server = null;
    serverV6 = null;
    ipv6Listening = false;
    isRunning = false;
    port = 443;
    certCache = new Map();
    upstreamAgent = new https.Agent({ keepAlive: true, maxSockets: 50 });
    upstreamDnsCache = new Map();
    static DNS_CACHE_TTL_MS = 300_000;
    httpsRequest = https.request;
    setHttpsRequestForTesting(customRequest) {
        this.httpsRequest = customRequest;
    }
    resetHttpsRequestForTesting() {
        this.httpsRequest = https.request;
    }
    constructor(profileManager, rotator) {
        this.profileManager = profileManager;
        this.rotator = rotator;
    }
    static getInstance(profileManager, rotator) {
        if (!MitmServer.instance) {
            if (!profileManager || !rotator) {
                throw new Error('ProfileManager and AccountRotator required to initialize MitmServer');
            }
            MitmServer.instance = new MitmServer(profileManager, rotator);
        }
        else if (profileManager && rotator) {
            MitmServer.instance.profileManager = profileManager;
            MitmServer.instance.rotator = rotator;
        }
        return MitmServer.instance;
    }
    getDirectLinkModel() {
        return this.profileManager.getDirectLinkModel();
    }
    setDirectLinkModel(model) {
        return this.profileManager.setDirectLinkModel(model);
    }
    getEffectiveDirectLinkModel() {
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
    getStatus() {
        return {
            running: this.isRunning,
            port: this.port,
            ipv6Listening: this.ipv6Listening,
            certTrusted: certManager_1.CertManager.isCertTrusted(),
            isFallback: this.port !== 443,
            directLinkModel: this.getDirectLinkModel(),
            effectiveModel: this.getEffectiveDirectLinkModel()
        };
    }
    probeTcpPort(host, port, timeoutMs = 250) {
        return new Promise((resolve) => {
            let settled = false;
            const done = (ok) => {
                if (settled)
                    return;
                settled = true;
                try {
                    socket.destroy();
                }
                catch (_) { }
                resolve(ok);
            };
            const socket = net.connect({ host, port });
            socket.setTimeout(timeoutMs);
            socket.once('connect', () => done(true));
            socket.once('timeout', () => done(false));
            socket.once('error', () => done(false));
        });
    }
    /**
     * Kiểm tra thực tế không cần sudo xem lưu lượng tới cổng 443 trên loopback (IPv4)
     * đã được chuyển tiếp tới MITM Server (hoặc MITM đang chạy thẳng trên 443) hay chưa.
     */
    checkPortForwardReachable(timeoutMs = 250) {
        if (!this.isRunning)
            return Promise.resolve(false);
        if (this.port === 443)
            return Promise.resolve(true);
        return this.probeTcpPort('127.0.0.1', 443, timeoutMs);
    }
    /**
     * Kiểm tra thực tế không cần sudo xem lưu lượng tới cổng 443 trên loopback IPv6 (::1)
     * đã được chuyển tiếp tới MITM Server hay chưa.
     */
    checkIpv6PortForwardReachable(timeoutMs = 250) {
        if (!this.isRunning || !this.ipv6Listening)
            return Promise.resolve(false);
        if (this.port === 443)
            return Promise.resolve(true);
        return this.probeTcpPort('::1', 443, timeoutMs);
    }
    static buildOneClickEnableCommand(platform = process.platform, targetMitmPort = 8443, options) {
        if (platform === 'win32') {
            const winCaPath = `${certManager_1.CertManager.getMitmDir()}\\rootCA.crt`;
            const winInnerScript = [
                dnsManager_1.DnsManager.getWindowsEnableScript(),
                `certutil -addstore -f "ROOT" "${winCaPath}"`,
                `if ($LASTEXITCODE -ne 0) { certutil -user -addstore -f "ROOT" "${winCaPath}" }`,
                targetMitmPort !== 443 ? `Start-Service iphlpsvc -ErrorAction SilentlyContinue` : '',
                targetMitmPort !== 443
                    ? `netsh interface portproxy delete v4tov4 listenport=443 listenaddress=127.0.0.1; netsh interface portproxy delete v6tov6 listenport=443 listenaddress=::1`
                    : '',
                targetMitmPort !== 443
                    ? `netsh interface portproxy add v4tov4 listenport=443 listenaddress=127.0.0.1 connectport=${targetMitmPort} connectaddress=127.0.0.1; netsh interface portproxy add v6tov6 listenport=443 listenaddress=::1 connectport=${targetMitmPort} connectaddress=::1`
                    : '',
                `Resolve-DnsName daily-cloudcode-pa.googleapis.com -Type A -ErrorAction SilentlyContinue`,
                `Resolve-DnsName daily-cloudcode-pa.googleapis.com -Type AAAA -ErrorAction SilentlyContinue`,
                `Write-Host "Hoan tat kich hoat Direct Link (IPv4+IPv6) cho Windows! Hay khoi dong lai Antigravity IDE." -ForegroundColor Green`
            ]
                .filter(Boolean)
                .join('\r\n');
            const winEncodedCmd = Buffer.from(winInnerScript, 'utf16le').toString('base64');
            return `powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoExit','-NoProfile','-EncodedCommand','${winEncodedCmd}'"`;
        }
        const parts = [];
        if (!options?.certSynced) {
            parts.push(`(${certManager_1.CertManager.getTrustCommand(platform)})`);
        }
        parts.push(`(${dnsManager_1.DnsManager.getEnableCommand(platform)})`);
        if (targetMitmPort !== 443) {
            parts.push(`(${portForwardManager_1.PortForwardManager.getEnableCommand(443, targetMitmPort, platform)})`);
        }
        parts.push('echo "✓ Hoan tat kich hoat Direct Link (IPv4+IPv6)! Hay khoi dong lai Antigravity IDE."');
        return parts.join(' && ');
    }
    static buildOneClickRestoreCommand(platform = process.platform, targetMitmPort = 8443, options) {
        const removeRootCA = options?.removeRootCA === true;
        if (platform === 'win32') {
            const winInnerScript = [
                dnsManager_1.DnsManager.getWindowsDisableScript(),
                portForwardManager_1.PortForwardManager.getWindowsDisableScript(443),
                removeRootCA ? certManager_1.CertManager.getRemoveRootCACommand('win32') : '',
                `Write-Host "Hoan tat khoi phuc Windows ve trang thai nguyen ban 100%! Hay khoi dong lai Antigravity IDE." -ForegroundColor Green`
            ]
                .filter(Boolean)
                .join('\r\n');
            const winEncodedCmd = Buffer.from(winInnerScript, 'utf16le').toString('base64');
            return `powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoExit','-NoProfile','-EncodedCommand','${winEncodedCmd}'"`;
        }
        const parts = [
            `(${dnsManager_1.DnsManager.getDisableCommand(platform)})`,
            `(${portForwardManager_1.PortForwardManager.getDisableCommand(443, targetMitmPort, platform)} 2>/dev/null || true)`
        ];
        if (removeRootCA) {
            parts.push(`(${certManager_1.CertManager.getRemoveRootCACommand(platform)})`);
        }
        else {
            const rmPem = certManager_1.CertManager.getRemoveSystemSslCertPemCommand(platform);
            if (rmPem) {
                parts.push(`(${rmPem} 2>/dev/null || true)`);
            }
        }
        parts.push('echo "✓ Hoan tat khoi phuc he thong ve trang thai ban dau 100%! Hay khoi dong lai Antigravity IDE."');
        return parts.join(' && ');
    }
    getActivePort() {
        return this.port;
    }
    async start(port = 443) {
        if (this.isRunning)
            return;
        this.port = port;
        const rootCA = certManager_1.CertManager.ensureRootCA();
        const options = {
            key: rootCA.key,
            cert: rootCA.cert,
            SNICallback: (servername, cb) => {
                try {
                    if (this.certCache.has(servername)) {
                        return cb(null, this.certCache.get(servername));
                    }
                    const domainCert = certManager_1.CertManager.getCertForDomain(servername);
                    const ctx = tls.createSecureContext({
                        key: domainCert.key,
                        cert: `${domainCert.cert.toString('utf8')}\n${rootCA.cert.toString('utf8')}`
                    });
                    this.certCache.set(servername, ctx);
                    cb(null, ctx);
                }
                catch (e) {
                    cb(e);
                }
            }
        };
        this.server = https.createServer(options, (req, res) => {
            this.handleFastPipe(req, res);
        });
        const tryListen = (listenPort) => {
            return new Promise((resolve, reject) => {
                const onError = (err) => {
                    this.server.removeListener('listening', onListening);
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
                    this.server.removeListener('error', onError);
                    this.isRunning = true;
                    this.port = listenPort;
                    console.log(`[MitmServer] Fast-Pipe MITM Server đang lắng nghe tại 127.0.0.1:${this.port}`);
                    resolve();
                };
                this.server.once('error', onError);
                this.server.once('listening', onListening);
                this.server.listen(listenPort, '127.0.0.1');
            });
        };
        await tryListen(this.port);
        // Mở thêm listener IPv6 trên ::1 cùng cổng để đón lưu lượng dual-stack (Antigravity / Go ưu tiên IPv6)
        await new Promise((resolve) => {
            try {
                const v6Server = https.createServer(options, (req, res) => {
                    this.handleFastPipe(req, res);
                });
                v6Server.once('error', (err) => {
                    this.ipv6Listening = false;
                    this.serverV6 = null;
                    console.warn(`[MitmServer] Không thể lắng nghe IPv6 [::1]:${this.port} (${err?.code || err?.message}). Tiếp tục chạy IPv4.`);
                    resolve();
                });
                v6Server.once('listening', () => {
                    this.serverV6 = v6Server;
                    this.ipv6Listening = true;
                    console.log(`[MitmServer] Fast-Pipe MITM Server (IPv6) đang lắng nghe tại [::1]:${this.port}`);
                    resolve();
                });
                v6Server.listen({ host: '::1', port: this.port, ipv6Only: true });
            }
            catch {
                this.ipv6Listening = false;
                this.serverV6 = null;
                resolve();
            }
        });
        // MAC-22: Chỉ tiêm cấu hình IDE / cert.pem / Keychain SAU KHI tryListen() thành công
        try {
            certManager_1.CertManager.injectAntigravityIdeSettings();
            certManager_1.CertManager.syncSystemSslCertPem();
            this.profileManager.exportActiveSessionToAntigravityKeychain();
        }
        catch (_) { }
    }
    restoreNativeAntigravityState(options) {
        const platform = options?.platform || process.platform;
        const dns = dnsManager_1.DnsManager.disable({ platform });
        const settings = certManager_1.CertManager.removeAntigravityIdeSettings();
        const systemCertPem = certManager_1.CertManager.removeSystemSslCertPem({ platform });
        const keychain = this.profileManager.restoreAntigravityKeychain(platform);
        let modelReset = false;
        if (options?.resetModel) {
            try {
                this.setDirectLinkModel('ide-default');
                modelReset = true;
            }
            catch (_) { }
        }
        let rootCaAttempted = false;
        if (options?.removeRootCA) {
            try {
                const rmUserCa = certManager_1.CertManager.removeUserRootCA(platform);
                rootCaAttempted = rmUserCa.attempted;
            }
            catch (_) { }
        }
        const commands = [];
        if (!dns.removed && dns.command)
            commands.push(dns.command);
        if (!systemCertPem.removed && systemCertPem.needsSudo && systemCertPem.command) {
            commands.push(systemCertPem.command);
        }
        const targetMitmPort = this.port && this.port !== 443 ? this.port : 8443;
        const fullParts = [
            dnsManager_1.DnsManager.getDisableCommand(platform),
            portForwardManager_1.PortForwardManager.getDisableCommand(443, targetMitmPort, platform)
        ];
        if (options?.removeRootCA) {
            fullParts.push(certManager_1.CertManager.getRemoveRootCACommand(platform));
        }
        else if (platform === 'darwin' || platform === 'linux') {
            const rmPem = certManager_1.CertManager.getRemoveSystemSslCertPemCommand(platform);
            if (rmPem)
                fullParts.push(`(${rmPem} 2>/dev/null || true)`);
        }
        const fullRestoreCommand = platform === 'win32'
            ? fullParts.join('; ')
            : fullParts.map((p) => `(${p})`).join(' && ');
        const needsSudo = Boolean((!dns.removed && dns.needsSudo) ||
            (!systemCertPem.removed && systemCertPem.needsSudo));
        const restoreCommand = commands.join(' && ');
        const fullyRestored = dns.removed && settings.restored && systemCertPem.removed && keychain.restored;
        return {
            dns,
            settings,
            systemCertPem,
            keychain,
            modelReset,
            rootCaAttempted,
            needsSudo,
            restoreCommand,
            fullRestoreCommand,
            fullyRestored
        };
    }
    stop() {
        return new Promise((resolve) => {
            const closeServer = (srv) => new Promise((done) => {
                if (!srv)
                    return done();
                try {
                    srv.close(() => done());
                }
                catch {
                    done();
                }
            });
            const finalize = () => {
                this.isRunning = false;
                this.ipv6Listening = false;
                this.server = null;
                this.serverV6 = null;
                try {
                    this.restoreNativeAntigravityState();
                }
                catch (_) { }
                resolve();
            };
            if (this.isRunning && (this.server || this.serverV6)) {
                Promise.all([closeServer(this.server), closeServer(this.serverV6)]).then(finalize);
            }
            else {
                finalize();
            }
        });
    }
    resolveTargetHost(req) {
        const rawHost = (req.headers.host || 'cloudcode-pa.googleapis.com').split(':')[0].trim().toLowerCase();
        return rawHost === 'daily-cloudcode-pa.googleapis.com'
            ? 'daily-cloudcode-pa.googleapis.com'
            : 'cloudcode-pa.googleapis.com';
    }
    isGenerationEndpoint(urlPath) {
        if (!urlPath)
            return false;
        if (exports.MANAGEMENT_ENDPOINTS.some((ep) => urlPath.includes(ep))) {
            return false;
        }
        return urlPath.includes('streamGenerateContent') || urlPath.includes('generateContent');
    }
    createUpstreamLookup(customResolver) {
        return (hostname, opts, cb) => {
            const callback = typeof opts === 'function' ? opts : cb;
            const isAll = typeof opts === 'object' && opts?.all;
            const now = Date.now();
            const cached = this.upstreamDnsCache.get(hostname);
            const deliver = (addresses) => {
                const ip = addresses[Math.floor(Math.random() * addresses.length)];
                if (isAll) {
                    callback(null, [{ address: ip, family: 4 }]);
                }
                else {
                    callback(null, ip, 4);
                }
            };
            const fetchAndCache = (notifyCallback) => {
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
                        }
                        else {
                            callback(err || new Error(`Cannot resolve upstream IP for ${hostname}`));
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
    async resolveStableManagementAuthHeader(originalAuthHeader) {
        const fallbackOriginal = Array.isArray(originalAuthHeader) ? originalAuthHeader[0] : originalAuthHeader;
        try {
            const profiles = this.profileManager.listProfiles();
            const activeName = this.profileManager.getActiveProfileName();
            let targetProfileName = null;
            if (activeName && !activeName.startsWith('ext:')) {
                const activeSummary = profiles.find((p) => p.name === activeName);
                if (activeSummary &&
                    (activeSummary.type === 'oauth' || activeSummary.type === 'token') &&
                    !activeSummary.isBlockedAntigravity) {
                    targetProfileName = activeSummary.name;
                }
            }
            if (!targetProfileName) {
                const firstValid = profiles.find((p) => (p.type === 'oauth' || p.type === 'token') && !p.isBlockedAntigravity);
                if (firstValid) {
                    targetProfileName = firstValid.name;
                }
            }
            if (targetProfileName) {
                const creds = await this.profileManager.getTokenForProfile(targetProfileName);
                if (creds &&
                    (creds.type === 'oauth' || creds.type === 'token') &&
                    creds.access_token &&
                    creds.access_token !== 'web_session_cookie') {
                    return `Bearer ${creds.access_token}`;
                }
            }
        }
        catch (e) {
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
    async handleFastPipe(req, res) {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
            const rawBodyBuffer = Buffer.concat(chunks);
            const urlPath = req.url || '/';
            if (!this.isGenerationEndpoint(urlPath)) {
                await this.handleManagementRequest(req, res, rawBodyBuffer);
            }
            else {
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
    async handleManagementRequest(req, res, rawBodyBuffer) {
        const targetHost = this.resolveTargetHost(req);
        const targetPath = req.url || '/';
        const upstreamHeaders = {};
        for (const [k, v] of Object.entries(req.headers)) {
            if (!v)
                continue;
            const lk = k.toLowerCase();
            if (lk === 'host' || lk === 'connection' || lk === 'content-length')
                continue;
            upstreamHeaders[k] = v;
        }
        const resolvedAuth = await this.resolveStableManagementAuthHeader(req.headers['authorization']);
        if (resolvedAuth) {
            upstreamHeaders['authorization'] = resolvedAuth;
        }
        upstreamHeaders['host'] = targetHost;
        upstreamHeaders['content-length'] = String(rawBodyBuffer.length);
        return new Promise((resolve) => {
            const proxyReq = https.request({
                host: targetHost,
                port: 443,
                path: targetPath,
                method: req.method || 'POST',
                headers: upstreamHeaders,
                lookup: this.createUpstreamLookup(),
                agent: this.upstreamAgent
            }, (proxyRes) => {
                const statusCode = proxyRes.statusCode || 200;
                const resHeaders = {};
                for (const [hk, hv] of Object.entries(proxyRes.headers)) {
                    if (hv)
                        resHeaders[hk] = hv;
                }
                res.writeHead(statusCode, resHeaders);
                proxyRes.pipe(res);
                proxyRes.on('end', () => resolve());
            });
            proxyReq.on('error', (err) => {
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
    resolveGenerationModelCandidates(parsedBody) {
        const rawOriginalModel = parsedBody?.model || 'gemini-3-flash';
        const originalModel = isCloudCodeNativeModel(rawOriginalModel)
            ? rawOriginalModel
            : 'gemini-3-flash';
        const fallbackMgr = new modelFallback_1.ModelFallbackManager(this.profileManager);
        const directLinkModel = this.getDirectLinkModel();
        const sanitizeCandidates = (list) => {
            const valid = list
                .map((m) => normalizeCloudCodeModelName(m))
                .filter((m) => isCloudCodeNativeModel(m))
                .map((m) => (0, modelFallback_1.resolveUpstreamModel)(m))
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
        const applyComboStrategy = (combo) => {
            const cloudCodeModels = Array.from(new Set((combo.models || [])
                .map((m) => normalizeCloudCodeModelName(m))
                .filter((m) => isCloudCodeNativeModel(m))));
            if (cloudCodeModels.length === 0) {
                return sanitizeCandidates([originalModel, ...fallbackMgr.getUpstreamFallbackChain(originalModel)]);
            }
            const normalizedActiveModel = combo.activeModel ? normalizeCloudCodeModelName(combo.activeModel) : '';
            if (combo.strategy === 'smart-routing') {
                const contentsOrMessages = parsedBody?.contents || parsedBody?.messages || parsedBody?.request?.contents || [];
                const tools = parsedBody?.tools || parsedBody?.request?.tools || [];
                const analysis = smartRouter_1.SmartRouter.calculateComplexity(contentsOrMessages, tools);
                console.log(`[MitmFastPipe] 🧠 SmartRouter phân tích: isComplex=${analysis.isComplex}, score=${analysis.score} (${analysis.reason})`);
                const prioritized = smartRouter_1.SmartRouter.prioritizeModels(cloudCodeModels, analysis.isComplex);
                let orderedModels = prioritized;
                if (normalizedActiveModel && cloudCodeModels.includes(normalizedActiveModel)) {
                    const isChosenSmart = smartRouter_1.SmartRouter.isSmartModel(normalizedActiveModel);
                    const isChosenFast = smartRouter_1.SmartRouter.isFastModel(normalizedActiveModel);
                    if ((analysis.isComplex && isChosenSmart) || (!analysis.isComplex && isChosenFast)) {
                        orderedModels = [normalizedActiveModel, ...prioritized.filter((m) => m !== normalizedActiveModel)];
                    }
                }
                const candidates = sanitizeCandidates(orderedModels);
                console.log(`[MitmFastPipe] ⚡ Áp dụng Smart-Routing [${combo.name}]: Model ưu tiên hàng đầu [${orderedModels[0]}] -> ${candidates[0]}`);
                return candidates;
            }
            const chosen = normalizedActiveModel && isCloudCodeNativeModel(normalizedActiveModel)
                ? normalizedActiveModel
                : cloudCodeModels[0];
            const otherModels = cloudCodeModels.filter((m) => m !== chosen);
            const candidates = sanitizeCandidates([chosen, ...otherModels]);
            console.log(`[MitmFastPipe] ⚡ Áp dụng Combo [${combo.name}]: Model đã chọn [${chosen}] (${candidates[0]})`);
            return candidates;
        };
        if (directLinkModel && directLinkModel !== 'ide-default') {
            if (directLinkModel === 'smart-routing') {
                const contentsOrMessages = parsedBody?.contents || parsedBody?.messages || parsedBody?.request?.contents || [];
                const tools = parsedBody?.tools || parsedBody?.request?.tools || [];
                const analysis = smartRouter_1.SmartRouter.calculateComplexity(contentsOrMessages, tools);
                const defaultPool = ['gemini-3-flash', 'gemini-4-neon-high', 'claude-sonnet-5-5-high'];
                const prioritized = smartRouter_1.SmartRouter.prioritizeModels(defaultPool, analysis.isComplex);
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
                const forcedUpstream = (0, modelFallback_1.resolveUpstreamModel)(directLinkModel);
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
    async handleGenerationRequest(req, res, rawBodyBuffer) {
        let parsedBody = null;
        try {
            parsedBody = JSON.parse(rawBodyBuffer.toString('utf8'));
        }
        catch (_) { }
        const originalModel = parsedBody?.model || 'gemini-3-flash';
        const { modelCandidates, activeCombo } = this.resolveGenerationModelCandidates(parsedBody);
        const targetHost = this.resolveTargetHost(req);
        const targetPath = req.url || '/v1internal:streamGenerateContent';
        let lastError = null;
        const sendUpstreamGenerationRequest = (bodyBuf, authHeaderValue, profileLabel, emailLabel, modelLabel) => {
            return new Promise((resolve, reject) => {
                const upstreamHeaders = {};
                for (const [k, v] of Object.entries(req.headers)) {
                    if (!v)
                        continue;
                    const lk = k.toLowerCase();
                    if (lk === 'host' || lk === 'connection' || lk === 'content-length')
                        continue;
                    upstreamHeaders[k] = v;
                }
                if (authHeaderValue) {
                    upstreamHeaders['authorization'] = authHeaderValue;
                }
                upstreamHeaders['host'] = targetHost;
                upstreamHeaders['content-length'] = String(bodyBuf.length);
                const proxyReq = this.httpsRequest({
                    host: targetHost,
                    port: 443,
                    path: targetPath,
                    method: req.method || 'POST',
                    headers: upstreamHeaders,
                    lookup: this.createUpstreamLookup(),
                    agent: this.upstreamAgent
                }, (proxyRes) => {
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
                        const errChunks = [];
                        proxyRes.on('data', (c) => errChunks.push(c));
                        proxyRes.on('end', () => {
                            const errMsg = Buffer.concat(errChunks).toString('utf8');
                            reject({ status: statusCode, message: errMsg });
                        });
                        return;
                    }
                    const resHeaders = {};
                    for (const [hk, hv] of Object.entries(proxyRes.headers)) {
                        if (hv)
                            resHeaders[hk] = hv;
                    }
                    res.writeHead(statusCode, resHeaders);
                    proxyRes.on('data', (chunk) => {
                        const str = chunk.toString('utf8');
                        const pMatch = str.match(/"promptTokenCount"\s*:\s*(\d+)/);
                        if (pMatch)
                            promptTokens = parseInt(pMatch[1], 10);
                        const cMatch = str.match(/"candidatesTokenCount"\s*:\s*(\d+)/);
                        if (cMatch)
                            completionTokens = parseInt(cMatch[1], 10);
                        const tMatch = str.match(/"totalTokenCount"\s*:\s*(\d+)/);
                        if (tMatch)
                            totalTokens = parseInt(tMatch[1], 10);
                    });
                    proxyRes.pipe(res);
                    proxyRes.on('end', () => {
                        const latencyMs = Date.now() - reqStartTime;
                        let finalTokens = totalTokens || promptTokens + completionTokens;
                        if (finalTokens === 0)
                            finalTokens = Math.max(1, Math.round(bodyBuf.length / 4));
                        const displayModel = (0, modelFallback_1.normalizeDisplayModel)(modelLabel);
                        tracker_1.usageTracker.record({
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
                                }
                                catch (_) { }
                            });
                        }
                        resolve();
                    });
                });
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
                    let resolvedAuthHeader;
                    if (creds &&
                        creds.access_token &&
                        creds.access_token !== 'web_session_cookie' &&
                        creds.type !== 'web_session' &&
                        creds.type !== 'api_key') {
                        resolvedAuthHeader = `Bearer ${creds.access_token}`;
                    }
                    else {
                        resolvedAuthHeader = await this.resolveStableManagementAuthHeader(req.headers['authorization']);
                    }
                    await sendUpstreamGenerationRequest(currentBodyBuffer, resolvedAuthHeader, creds?.profile || 'ide-session', creds?.email || 'ide-session', targetModel);
                });
                // Thành công
                return;
            }
            catch (err) {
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
                await sendUpstreamGenerationRequest(rawBodyBuffer, rawIdeAuth, 'ide-native-fallback', 'ide-native', originalModel);
                return;
            }
            catch (fallbackErr) {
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
        }
        catch (_) { }
        res.end(formatGoogleRpcError(finalStatus, errMsg));
    }
}
exports.MitmServer = MitmServer;
