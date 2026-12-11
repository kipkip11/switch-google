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

  describe('MAC-20 -> MAC-23: Direct Link Strict Lifecycle Isolation & Hermetic Restore', () => {
    it('MAC-20 & MAC-23: DnsManager.hasAnyRedirect phát hiện cả trường hợp sót 1 domain và DnsManager.disable gỡ sạch trên file hosts tạm', async () => {
      const fs = await import('fs');
      const os = await import('os');
      const path = await import('path');
      const { DnsManager } = await import('../src/mitm/dnsManager');

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-hosts-mac20-'));
      try {
        const tmpHosts = path.join(tmpDir, 'hosts');
        // Chỉ còn sót 1 trong 2 domain -> isEnabled() = false nhưng hasAnyRedirect() = true
        fs.writeFileSync(
          tmpHosts,
          '127.0.0.1 localhost\n# BEGIN SWITCH-GOOGLE MITM\n127.0.0.1 cloudcode-pa.googleapis.com\n# END SWITCH-GOOGLE MITM\n',
          'utf8'
        );

        expect(DnsManager.isEnabled(tmpHosts)).toBe(false);
        expect(DnsManager.hasAnyRedirect(tmpHosts)).toBe(true);

        const disableRes = DnsManager.disable({ hostsFile: tmpHosts, platform: 'darwin' });
        expect(disableRes.removed).toBe(true);
        expect(disableRes.hadEntries).toBe(true);
        expect(disableRes.needsSudo).toBe(false);
        expect(DnsManager.hasAnyRedirect(tmpHosts)).toBe(false);
        expect(fs.readFileSync(tmpHosts, 'utf8')).toContain('127.0.0.1 localhost');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('MAC-20 & MAC-21: setActiveProfile không tự ghi Keychain; export/restore Keychain dùng backup idempotent quyền 0o600 trên mock executor', async () => {
      const fs = await import('fs');
      const os = await import('os');
      const path = await import('path');
      const { ProfileManager } = await import('../src/profiles/manager');

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-keychain-mac21-'));
      try {
        const backupPath = path.join(tmpDir, 'antigravity-keychain-backup.json');
        let storedKeychainValue: string | null = 'go-keyring-base64:ORIGINAL_USER_SESSION';
        const mockExecutor = {
          readDarwin: jest.fn(() => storedKeychainValue),
          writeDarwin: jest.fn((val: string) => {
            storedKeychainValue = val;
          }),
          deleteDarwin: jest.fn(() => {
            storedKeychainValue = null;
          }),
          readWin32: jest.fn(() => storedKeychainValue),
          writeWin32: jest.fn((val: string) => {
            storedKeychainValue = val;
          }),
          deleteWin32: jest.fn(() => {
            storedKeychainValue = null;
          })
        };

        const profilesData: any = {
          activeProfile: 'p1',
          profiles: {
            p1: {
              name: 'p1',
              email: 'user1@gmail.com',
              type: 'oauth',
              tokens: { access_token: 'tok-1', refresh_token: 'ref-1', expiry_date: Date.now() + 3600_000 },
              createdAt: Date.now(),
              updatedAt: Date.now()
            },
            p2: {
              name: 'p2',
              email: 'user2@gmail.com',
              type: 'oauth',
              tokens: { access_token: 'tok-2', refresh_token: 'ref-2', expiry_date: Date.now() + 3600_000 },
              createdAt: Date.now(),
              updatedAt: Date.now()
            }
          }
        };
        const fakeStorage: any = {
          load: () => profilesData,
          save: (d: any) => Object.assign(profilesData, d)
        };
        const pm = new ProfileManager(fakeStorage);

        // MAC-21: setActiveProfile() tuyệt đối không gọi exportActiveSessionToAntigravityKeychain()
        const exportSpy = jest.spyOn(pm, 'exportActiveSessionToAntigravityKeychain');
        pm.setActiveProfile('p2');
        expect(exportSpy).not.toHaveBeenCalled();
        exportSpy.mockRestore();

        // Export lần 1 (lưu backup bản gốc)
        expect(pm.exportActiveSessionToAntigravityKeychain('darwin', { backupPath, executor: mockExecutor })).toBe(true);
        expect(pm.isAntigravityKeychainInjected({ backupPath })).toBe(true);
        expect(fs.statSync(backupPath).mode & 0o777).toBe(0o600);
        expect(storedKeychainValue).not.toBe('go-keyring-base64:ORIGINAL_USER_SESSION');

        // Đổi sang p1 và export lần 2 -> backup KHÔNG được bị ghi đè bởi token của p2
        pm.setActiveProfile('p1');
        expect(pm.exportActiveSessionToAntigravityKeychain('darwin', { backupPath, executor: mockExecutor })).toBe(true);
        const backupJson = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
        expect(backupJson.rawValue).toBe('go-keyring-base64:ORIGINAL_USER_SESSION');

        // Restore -> khôi phục nguyên bản ORIGINAL_USER_SESSION và xóa file backup
        const restoreRes = pm.restoreAntigravityKeychain('darwin', { backupPath, executor: mockExecutor });
        expect(restoreRes.restored).toBe(true);
        expect(restoreRes.action).toBe('restored-original');
        expect(storedKeychainValue).toBe('go-keyring-base64:ORIGINAL_USER_SESSION');
        expect(fs.existsSync(backupPath)).toBe(false);
        expect(pm.isAntigravityKeychainInjected({ backupPath })).toBe(false);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('MAC-22: MitmServer.start() không tiêm gì nếu bind port thất bại; MitmServer.stop() tự động gọi restoreNativeAntigravityState()', async () => {
      const net = await import('net');
      const { CertManager } = await import('../src/mitm/certManager');

      const injectSpy = jest.spyOn(CertManager, 'injectAntigravityIdeSettings').mockReturnValue({ updated: true, settingsPath: null });
      const pemSpy = jest.spyOn(CertManager, 'syncSystemSslCertPem').mockReturnValue(true);
      const exportSpy = jest.spyOn(profileManager, 'exportActiveSessionToAntigravityKeychain').mockReturnValue(true);
      const restoreKeychainSpy = jest
        .spyOn(profileManager, 'restoreAntigravityKeychain')
        .mockReturnValue({ restored: true, hadBackup: false, action: 'noop' });

      // Chiếm trước một ephemeral port trên 127.0.0.1 để ép MitmServer.start() gặp EADDRINUSE thật
      const blocker = net.createServer();
      await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
      const occupiedPort = (blocker.address() as any).port;

      try {
        // Bind cổng đang bị chiếm -> KHÔNG được tiêm settings/cert.pem/Keychain
        await expect(mitm.start(occupiedPort)).rejects.toThrow();
        expect(injectSpy).not.toHaveBeenCalled();
        expect(pemSpy).not.toHaveBeenCalled();
        expect(exportSpy).not.toHaveBeenCalled();

        // stop() phải tự động gọi restoreNativeAntigravityState()
        const restoreSpy = jest.spyOn(mitm, 'restoreNativeAntigravityState').mockReturnValue({
          dns: { removed: true, hadEntries: false, needsSudo: false, command: '' },
          settings: { restored: true, restoredPaths: [], errors: [] },
          systemCertPem: { removed: true, hadBlock: false, remainingCerts: 100, needsSudo: false, command: '' },
          keychain: { restored: true, hadBackup: false, action: 'noop' },
          modelReset: false,
          rootCaAttempted: false,
          needsSudo: false,
          restoreCommand: '',
          fullRestoreCommand: '',
          fullyRestored: true
        });
        await mitm.stop();
        expect(restoreSpy).toHaveBeenCalledTimes(1);
        restoreSpy.mockRestore();
      } finally {
        await new Promise<void>((resolve) => blocker.close(() => resolve()));
        injectSpy.mockRestore();
        pemSpy.mockRestore();
        exportSpy.mockRestore();
        restoreKeychainSpy.mockRestore();
      }
    });

    it('MAC-23: Giao diện UI chứa đủ 3 trạng thái banner và nút khôi phục gọi POST /api/mitm/restore', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const html = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
      const js = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'management-view.js'), 'utf8');
      const css = fs.readFileSync(path.join(process.cwd(), 'public', 'css', 'components.css'), 'utf8');

      expect(html).toContain('id="mitm-stale-redirect-alert"');
      expect(html).toContain('MẶC ĐỊNH · ANTIGRAVITY GỐC');
      expect(js).toContain('ĐANG BẬT · SWITCH GOOGLE');
      expect(js).toContain('TREO CẤU HÌNH · CẦN KHÔI PHỤC');
      expect(js).toContain("fetch('/api/mitm/restore'");
      expect(js).toContain('restoreNativeAntigravity');
      expect(css).toContain('.mitm-banner--stale');
      expect(css).toContain('.mitm-stale-pill');
    });

    it('Dual-stack IPv6 + agy:: Combo Normalization + Integration cURL Auth & Sidebar Class Guards', async () => {
      const { DnsManager } = await import('../src/mitm/dnsManager');

      // 1. DnsManager phải sinh cả 127.0.0.1 và ::1 và dùng printf an toàn cho bash/zsh
      const macHostsCmd = DnsManager.getEnableCommand('darwin');
      expect(macHostsCmd).toContain('printf');
      expect(macHostsCmd).toContain('127.0.0.1 daily-cloudcode-pa.googleapis.com');
      expect(macHostsCmd).toContain('::1 daily-cloudcode-pa.googleapis.com');
      expect(macHostsCmd).toContain('::1 cloudcode-pa.googleapis.com');
      expect(macHostsCmd).toContain('dscacheutil -flushcache');

      const ipv6Content = [
        '127.0.0.1 daily-cloudcode-pa.googleapis.com',
        '::1 daily-cloudcode-pa.googleapis.com',
        '127.0.0.1 cloudcode-pa.googleapis.com',
        '::1 cloudcode-pa.googleapis.com'
      ].join('\n');
      expect(DnsManager.hasValidHostEntries(ipv6Content)).toBe(true);
      expect(DnsManager.hasIpv6HostEntries(ipv6Content)).toBe(true);
      expect(DnsManager.hasIpv6HostEntries('127.0.0.1 daily-cloudcode-pa.googleapis.com\n127.0.0.1 cloudcode-pa.googleapis.com')).toBe(false);

      // 2. Direct Link chuẩn hóa tiền tố agy:: trong Model Combo thay vì loại bỏ
      const agyCombo = profileManager.createCombo('AI ACP', 'fallback', [
        'agy::gemini-4-neon-high',
        'agy::gemini-3-flash'
      ]);
      mitm.setDirectLinkModel(`combo:${agyCombo.id}`);
      const resolved = mitm.resolveGenerationModelCandidates({
        model: 'gemini-3.5-flash-lite',
        contents: [{ role: 'user', parts: [{ text: 'hello' }] }]
      });
      expect(resolved.modelCandidates[0]).toBe('gemini-4-neon-high');
      expect(resolved.modelCandidates).toContain('gemini-3-flash');

      // 3. Integration UI: cURL có Authorization Bearer, có checklist Direct Link, có nút 1-click Unix và không còn class rail-label sai
      const html = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
      const js = fs.readFileSync(path.join(process.cwd(), 'public', 'js', 'management-view.js'), 'utf8');
      expect(html).toContain('Authorization: Bearer sk-switch-local');
      expect(html).toContain('id="mitm-readiness-checklist"');
      expect(html).toContain('id="unix-oneclick-row"');
      expect(html).toContain('id="btn-restore-mitm"');
      expect(html).toContain('id="mitm-restore-oneclick-row"');
      expect(html).toContain('id="mitm-restore-remove-ca"');
      expect(html).toContain('id="integ-os-win"');
      expect(html).toContain('testIntegrationGateway()');
      expect(html).not.toContain('class="rail-label"');
      expect(js).toContain('$env:OPENAI_BASE_URL=');
      expect(js).toContain('curl.exe');
      expect(js).toContain('confirmRestoreDirectLinkFactory');
    });

    it('Windows & macOS 1-Click Activate/Restore commands và resetModel về ide-default', async () => {
      // 1. Windows 1-Click Enable (1 lần UAC, iphlpsvc, IPv4+IPv6 hosts + portproxy)
      const winEnable = MitmServer.buildOneClickEnableCommand('win32', 8443);
      expect(winEnable).toContain('-Verb RunAs');
      expect(winEnable).toContain('-EncodedCommand');
      const enableB64Match = winEnable.match(/'-EncodedCommand','([^']+)'/);
      expect(enableB64Match).not.toBeNull();
      const decodedEnable = Buffer.from(enableB64Match![1], 'base64').toString('utf16le');
      expect(decodedEnable).toContain('Start-Service iphlpsvc');
      expect(decodedEnable).toContain('127.0.0.1 daily-cloudcode-pa.googleapis.com');
      expect(decodedEnable).toContain('::1 daily-cloudcode-pa.googleapis.com');
      expect(decodedEnable).toContain('portproxy add v4tov4');
      expect(decodedEnable).toContain('portproxy add v6tov6');

      // 2. Windows 1-Click Restore (1 lần UAC, gỡ cả hosts IPv4+IPv6, portproxy v4/v6, flushdns và Root CA)
      const winRestore = MitmServer.buildOneClickRestoreCommand('win32', 8443, { removeRootCA: true });
      expect(winRestore).toContain('-Verb RunAs');
      const restoreB64Match = winRestore.match(/'-EncodedCommand','([^']+)'/);
      expect(restoreB64Match).not.toBeNull();
      const decodedRestore = Buffer.from(restoreB64Match![1], 'base64').toString('utf16le');
      expect(decodedRestore).toContain('ipconfig /flushdns');
      expect(decodedRestore).toContain('portproxy delete v4tov4');
      expect(decodedRestore).toContain('portproxy delete v6tov6');
      expect(decodedRestore).toContain('certutil -delstore "ROOT" "Switch Google Root CA"');
      expect(decodedRestore).toContain('certutil -user -delstore "ROOT" "Switch Google Root CA"');

      // 3. macOS 1-Click Restore (gỡ hosts + pfctl + Root CA + flush DNS)
      const macRestore = MitmServer.buildOneClickRestoreCommand('darwin', 8443, { removeRootCA: true });
      expect(macRestore).toContain('pfctl -a com.apple/switchgoogle -F all');
      expect(macRestore).toContain('dscacheutil -flushcache');
      expect(macRestore).toContain('delete-certificate -c "Switch Google Root CA"');

      // 4. restoreNativeAntigravityState({ resetModel: true }) đặt lại direct_link_model về ide-default
      mitm.setDirectLinkModel('gemini-4-neon-high');
      expect(mitm.getDirectLinkModel()).toBe('gemini-4-neon-high');
      const restoreRes = mitm.restoreNativeAntigravityState({ resetModel: true, removeRootCA: false, platform: 'linux' });
      expect(restoreRes.modelReset).toBe(true);
      expect(mitm.getDirectLinkModel()).toBe('ide-default');
    });
  });
});
