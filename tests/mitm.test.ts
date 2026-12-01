import {
  MitmServer,
  formatGoogleRpcError,
  ALLOWED_DIRECT_LINK_MODELS,
  isCloudCodeNativeModel
} from '../src/mitm/mitmServer';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';
import { ProfileStorage } from '../src/auth/storage';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as https from 'https';
import { EventEmitter } from 'events';

describe('MitmServer & Direct Link Model Speed Engine', () => {
  let tempDir: string;
  let storage: ProfileStorage;
  let profileManager: ProfileManager;
  let rotator: AccountRotator;
  let mitm: MitmServer;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-google-mitm-test-'));
    storage = new ProfileStorage(tempDir);
    profileManager = new ProfileManager(storage);
    rotator = new AccountRotator(profileManager);
    mitm = MitmServer.getInstance(profileManager, rotator);
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  });

  describe('MAC-09 [UPSTREAM DNS CACHE SUB-MILLISECOND LOOKUP]', () => {
    it('Lần gọi lookup thứ 2 trở đi trong vòng TTL 300s phải đọc từ upstreamDnsCache và trả về < 1ms', (done) => {
      let dnsCallCount = 0;
      const fakeResolver = {
        resolve4: (hostname: string, cb: (err: any, addrs: string[]) => void) => {
          dnsCallCount++;
          setTimeout(() => cb(null, ['142.250.190.42']), 10);
        }
      };

      const lookup = mitm.createUpstreamLookup(fakeResolver);

      // Lần 1: cache miss, gọi fakeResolver
      lookup('cloudcode-pa.googleapis.com', {}, (err1: any, ip1: any) => {
        expect(err1).toBeNull();
        expect(ip1).toBe('142.250.190.42');
        expect(dnsCallCount).toBe(1);

        // Lần 2: cache hit tức thì
        const start = performance.now();
        lookup('cloudcode-pa.googleapis.com', {}, (err2: any, ip2: any) => {
          const duration = performance.now() - start;
          expect(err2).toBeNull();
          expect(ip2).toBe('142.250.190.42');
          expect(dnsCallCount).toBe(1); // KHÔNG gọi lại resolve4
          expect(duration).toBeLessThan(15); // Siêu tốc < 15ms trong test loop
          done();
        });
      });
    });
  });

  describe('MAC-10 [DIRECT LINK MODEL COMBOBOX & API OVERRIDE]', () => {
    it('Quản lý direct_link_model: get, set và fallback sang ide-default', () => {
      expect(mitm.getDirectLinkModel()).toBe('ide-default');

      mitm.setDirectLinkModel('gemini-3-flash');
      expect(mitm.getDirectLinkModel()).toBe('gemini-3-flash');
      expect(mitm.getStatus().directLinkModel).toBe('gemini-3-flash');

      mitm.setDirectLinkModel('smart-routing');
      expect(mitm.getDirectLinkModel()).toBe('smart-routing');
    });

    it('Áp dụng ép model đơn lẻ thành công trong resolveGenerationModelCandidates', () => {
      mitm.setDirectLinkModel('gemini-4-neon-high');
      const candidatesInfo = mitm.resolveGenerationModelCandidates({
        model: 'gemini-3-flash',
        contents: [{ role: 'user', parts: [{ text: 'test' }] }]
      });

      expect(candidatesInfo.modelCandidates[0]).toBe('gemini-4-neon-high');
    });

    it('Áp dụng chọn Model Combo (combo:<id>) thành công', () => {
      const combo = profileManager.createCombo('Super Trio', 'fallback', [
        'gemini-2.5-pro',
        'gemini-3-flash'
      ]);

      mitm.setDirectLinkModel(`combo:${combo.id}`);
      expect(mitm.getEffectiveDirectLinkModel()).toContain('Super Trio');

      const candidatesInfo = mitm.resolveGenerationModelCandidates({
        model: 'gemini-3-flash',
        contents: [{ role: 'user', parts: [{ text: 'hello' }] }]
      });

      expect(candidatesInfo.activeCombo?.id).toBe(combo.id);
      expect(candidatesInfo.modelCandidates[0]).toBe('gemini-2.5-pro');
    });

    it('ALLOWED_DIRECT_LINK_MODELS chứa đầy đủ các model hoạt động và không chứa model cũ đã gỡ', () => {
      expect(ALLOWED_DIRECT_LINK_MODELS).toContain('ide-default');
      expect(ALLOWED_DIRECT_LINK_MODELS).toContain('smart-routing');
      expect(ALLOWED_DIRECT_LINK_MODELS).toContain('gemini-3-flash');
      expect(ALLOWED_DIRECT_LINK_MODELS).toContain('gemini-4-neon-high');
      expect(ALLOWED_DIRECT_LINK_MODELS).toContain('gemini-4-hydrogen-high');
      expect(ALLOWED_DIRECT_LINK_MODELS).toContain('claude-sonnet-5-5-high');
      expect(ALLOWED_DIRECT_LINK_MODELS).not.toContain('gemini-3.8-flash-high');
      expect(ALLOWED_DIRECT_LINK_MODELS).not.toContain('gemini-4-argon-high');
    });
  });

  describe('MAC-12, MAC-13, MAC-14, MAC-15 [404 NOT FOUND PREVENTION & FAILOVER]', () => {
    it('MAC-14: isCloudCodeNativeModel lọc bỏ 100% non-CloudCode models (baidu/ernie, deepseek, openrouter, gpt)', () => {
      expect(isCloudCodeNativeModel('baidu/ernie-5.5-flash-preview:free')).toBe(false);
      expect(isCloudCodeNativeModel('deepseek-v3')).toBe(false);
      expect(isCloudCodeNativeModel('openrouter/auto')).toBe(false);
      expect(isCloudCodeNativeModel('gpt-4o')).toBe(false);
      expect(isCloudCodeNativeModel('qwen-2.5-coder-32b')).toBe(false);

      expect(isCloudCodeNativeModel('gemini-4-neon-medium')).toBe(true);
      expect(isCloudCodeNativeModel('gemini-3.5-flash-lite')).toBe(true);
      expect(isCloudCodeNativeModel('gemini-4-hydrogen-sonar')).toBe(true);
      expect(isCloudCodeNativeModel('gemini-3-flash')).toBe(true);
      expect(isCloudCodeNativeModel('claude-sonnet-5-5-high')).toBe(true);
    });

    it('MAC-12: Chế độ ide-default bảo toàn 100% originalModel của Antigravity IDE ở index 0 bất chấp activeSystemCombo chứa model ngoại lai', () => {
      const aiCombo = profileManager.createCombo('AI', 'smart-routing', [
        'baidu/ernie-5.5-flash-preview:free',
        'deepseek-v3',
        'gemini-4-neon-high'
      ]);
      profileManager.setSystemActiveCombo(aiCombo.id, true);

      mitm.setDirectLinkModel('ide-default');
      expect(mitm.getEffectiveDirectLinkModel()).toBe('ide-default (Theo Antigravity IDE)');

      const candidatesInfo = mitm.resolveGenerationModelCandidates({
        model: 'gemini-4-neon-medium',
        contents: [{ role: 'user', parts: [{ text: 'Hello Antigravity' }] }]
      });

      expect(candidatesInfo.modelCandidates[0]).toBe('gemini-4-neon-medium');
      expect(candidatesInfo.modelCandidates).not.toContain('baidu/ernie-5.5-flash-preview:free');
      expect(candidatesInfo.modelCandidates).not.toContain('deepseek-v3');
    });

    it('MAC-14: Khi chọn combo:<id> chứa cả model ngoại lai và model CloudCode, tự động lọc sạch model ngoại lai và giữ originalModel ở cuối', () => {
      const mixedCombo = profileManager.createCombo('Mixed Combo', 'fallback', [
        'baidu/ernie-5.5-flash-preview:free',
        'deepseek-v3',
        'gemini-3-flash'
      ]);
      mitm.setDirectLinkModel(`combo:${mixedCombo.id}`);

      const candidatesInfo = mitm.resolveGenerationModelCandidates({
        model: 'gemini-3.5-flash-lite',
        contents: [{ role: 'user', parts: [{ text: 'Check mixed combo' }] }]
      });

      expect(candidatesInfo.modelCandidates).not.toContain('baidu/ernie-5.5-flash-preview:free');
      expect(candidatesInfo.modelCandidates).not.toContain('deepseek-v3');
      expect(candidatesInfo.modelCandidates[0]).toBe('gemini-3-flash');
      expect(candidatesInfo.modelCandidates).toContain('gemini-3.5-flash-lite');
    });

    it('MAC-13 & MAC-15: Tự động failover sang model kế tiếp khi gặp HTTP 404 Not Found từ upstream thay vì pipe lỗi 404 về IDE', async () => {
      profileManager.addDirectTokenProfile(
        'test-oauth-acc',
        'dev@test.local',
        'valid-oauth-token-123'
      );

      mitm.setDirectLinkModel('gemini-4-neon-high');

      const requestedModels: string[] = [];
      mitm.setHttpsRequestForTesting(((options: any, callback: any) => {
        const reqEmitter: any = new EventEmitter();
        reqEmitter.end = (bodyBuf: Buffer) => {
          const parsed = JSON.parse(bodyBuf.toString('utf8'));
          requestedModels.push(parsed.model);

          const resEmitter: any = new EventEmitter();
          resEmitter.headers = { 'content-type': 'text/event-stream' };
          resEmitter.resume = jest.fn();
          resEmitter.pipe = (dest: any) => {
            resEmitter.on('data', (chunk: Buffer) => dest.write(chunk));
            resEmitter.on('end', () => dest.end());
          };

          if (requestedModels.length === 1) {
            // Model đầu tiên trả về 404 Requested entity was not found
            resEmitter.statusCode = 404;
            callback(resEmitter);
            resEmitter.emit(
              'data',
              Buffer.from(
                JSON.stringify({
                  error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND' }
                })
              )
            );
            resEmitter.emit('end');
          } else {
            // Model dự phòng thứ hai trả về 200 OK
            resEmitter.statusCode = 200;
            callback(resEmitter);
            resEmitter.emit('data', Buffer.from('data: {"candidates":[{"content":{"parts":[{"text":"OK"}]}}]}\n\n'));
            resEmitter.emit('end');
          }
        };
        return reqEmitter;
      }) as any);

      let writtenStatus = 0;
      const chunks: Buffer[] = [];
      const fakeReq: any = {
        url: '/v1internal:streamGenerateContent?alt=sse',
        method: 'POST',
        headers: {
          host: 'daily-cloudcode-pa.googleapis.com',
          authorization: 'Bearer ide-original-token'
        }
      };
      const fakeRes: any = {
        headersSent: false,
        writeHead: (status: number) => {
          writtenStatus = status;
          fakeRes.headersSent = true;
        },
        write: (chunk: Buffer) => chunks.push(Buffer.from(chunk)),
        end: () => {}
      };

      const rawBody = Buffer.from(
        JSON.stringify({
          model: 'gemini-3.5-flash-lite',
          project: 'cloudaicompanion-test',
          request: { contents: [{ role: 'user', parts: [{ text: 'Test 404 failover' }] }] }
        }),
        'utf8'
      );

      await mitm.handleGenerationRequest(fakeReq, fakeRes, rawBody);

      expect(requestedModels.length).toBeGreaterThanOrEqual(2);
      expect(requestedModels[0]).toBe('gemini-4-neon-high');
      expect(writtenStatus).toBe(200);
      expect(Buffer.concat(chunks).toString('utf8')).toContain('"OK"');

      mitm.resetHttpsRequestForTesting();
    });
  });

  describe('Windows Direct Link Compatibility (PowerShell 5.1 & hosts CRLF)', () => {
    it('DnsManager.hasValidHostEntries phát hiện đúng lỗi ghi 1 dòng comment \\n và chấp nhận file hosts hợp lệ', async () => {
      const { DnsManager } = await import('../src/mitm/dnsManager');

      const brokenSingleLine =
        '# BEGIN SWITCH-GOOGLE MITM\\n127.0.0.1 daily-cloudcode-pa.googleapis.com\\n127.0.0.1 cloudcode-pa.googleapis.com\\n# END SWITCH-GOOGLE MITM';
      expect(DnsManager.hasValidHostEntries(brokenSingleLine)).toBe(false);

      const validHosts = [
        '127.0.0.1 localhost',
        '# BEGIN SWITCH-GOOGLE MITM',
        '127.0.0.1 daily-cloudcode-pa.googleapis.com',
        '127.0.0.1 cloudcode-pa.googleapis.com',
        '# END SWITCH-GOOGLE MITM'
      ].join('\r\n');
      expect(DnsManager.hasValidHostEntries(validHosts)).toBe(true);
    });

    it('Lệnh Windows DNS & CertManager tương thích PowerShell 5.1 (không dùng || và không ghi literal \\n)', async () => {
      const { DnsManager } = await import('../src/mitm/dnsManager');
      const { CertManager } = await import('../src/mitm/certManager');

      const winDnsCmd = DnsManager.getEnableCommand('win32');
      expect(winDnsCmd).toContain('[Environment]::NewLine');
      expect(winDnsCmd).toContain('ipconfig /flushdns');
      expect(winDnsCmd).not.toContain("Value '# BEGIN");

      const winTrustCmd = CertManager.getTrustCommand('win32');
      expect(winTrustCmd).not.toContain('||');
      expect(winTrustCmd).toContain('certutil -addstore -f "ROOT"');
      expect(winTrustCmd).toContain('certutil -user -addstore -f "ROOT"');
    });
  });
});
