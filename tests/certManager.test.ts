import { CertManager } from '../src/mitm/certManager';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

describe('CertManager X509v3 & Go Compatibility', () => {
  test('should generate an RFC 5280 compliant X509v3 Root CA with CA:TRUE', () => {
    const rootCA = CertManager.ensureRootCA();
    expect(rootCA.key).toBeDefined();
    expect(rootCA.cert).toBeDefined();

    const certPath = path.join(CertManager.getMitmDir(), 'rootCA.crt');
    expect(fs.existsSync(certPath)).toBe(true);

    // Kiểm tra cấu trúc X509v3 bắt buộc cho Go crypto/x509
    const certText = execSync(`openssl x509 -text -noout -in "${certPath}"`, { encoding: 'utf8' });
    expect(certText).toContain('Version: 3');
    expect(certText).toContain('CA:TRUE');
    expect(certText).toContain('Certificate Sign');
    expect(certText).toContain('CRL Sign');
  });

  test('should generate a valid domain certificate verifiable against Root CA', () => {
    const domain = 'daily-cloudcode-pa.googleapis.com';
    const domainCert = CertManager.getCertForDomain(domain);
    expect(domainCert.key).toBeDefined();
    expect(domainCert.cert).toBeDefined();

    const caPath = path.join(CertManager.getMitmDir(), 'rootCA.crt');
    const domainCertPath = path.join(CertManager.getMitmDir(), 'certs', `${domain}.crt`);

    // Xác minh chuỗi tin cậy bằng OpenSSL
    const verifyOutput = execSync(`openssl verify -CAfile "${caPath}" "${domainCertPath}"`, {
      encoding: 'utf8'
    });
    expect(verifyOutput).toContain(`${domainCertPath}: OK`);

    // Kiểm tra SAN (Subject Alternative Names)
    const domainText = execSync(`openssl x509 -text -noout -in "${domainCertPath}"`, { encoding: 'utf8' });
    expect(domainText).toContain('DNS:daily-cloudcode-pa.googleapis.com');
    expect(domainText).toContain('IP Address:127.0.0.1');
    expect(domainText).toContain('CA:FALSE');
  });

  test('should generate appropriate trust command for macOS, Linux, and Windows', () => {
    const macCmd = CertManager.getTrustCommand('darwin');
    expect(macCmd).toContain('security add-trusted-cert');
    expect(macCmd).toContain('delete-certificate');

    const linuxCmd = CertManager.getTrustCommand('linux');
    expect(linuxCmd).toContain('update-ca-certificates');
    expect(linuxCmd).toContain('ca-certificates');

    const winCmd = CertManager.getTrustCommand('win32');
    expect(winCmd).toContain('certutil -user -addstore -f "ROOT"');
    expect(winCmd).toContain('certutil -addstore -f "ROOT"');

    // Kiểm tra lệnh gỡ Root CA đa nền tảng cho tính năng Khôi phục về ban đầu
    const rmMac = CertManager.getRemoveRootCACommand('darwin');
    expect(rmMac).toContain('delete-certificate');
    expect(rmMac).toContain('System.keychain');
    expect(rmMac).toContain('/etc/ssl/cert.pem');

    const rmWin = CertManager.getRemoveRootCACommand('win32');
    expect(rmWin).toContain('certutil -delstore "ROOT" "Switch Google Root CA"');
    expect(rmWin).toContain('certutil -user -delstore "ROOT" "Switch Google Root CA"');

    const rmLinux = CertManager.getRemoveRootCACommand('linux');
    expect(rmLinux).toContain('update-ca-certificates');
  });

  test('MAC-08: should build combined-ca-bundle.pem on win32 with tls.rootCertificates (>50 certs) and compute fingerprints without openssl', () => {
    CertManager.ensureRootCA();
    const bundlePath = CertManager.ensureCombinedCaBundle('win32');
    expect(fs.existsSync(bundlePath)).toBe(true);

    const bundleContent = fs.readFileSync(bundlePath, 'utf8');
    const certBlocks = bundleContent.split('-----BEGIN CERTIFICATE-----').length - 1;
    expect(certBlocks).toBeGreaterThan(50);
    expect(bundleContent).toContain('# BEGIN SWITCH-GOOGLE ROOT CA');
    expect(bundleContent).toContain('# END SWITCH-GOOGLE ROOT CA');

    // Khôi phục lại bundle mặc định của hệ thống hiện tại
    CertManager.ensureCombinedCaBundle();

    const caPath = path.join(CertManager.getMitmDir(), 'rootCA.crt');
    const caPem = fs.readFileSync(caPath, 'utf8');
    const fps = CertManager.computeCertFingerprints(caPem);
    expect(fps).not.toBeNull();
    expect(fps!.sha256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(fps!.sha1).toMatch(/^([0-9A-F]{2}:){19}[0-9A-F]{2}$/);
    expect(fps!.serialNumber.length).toBeGreaterThan(4);
  });

  test('MAC-20 & MAC-21 (Hermetic): ensureRootCA không tự tiêm settings.json; backup/restore settings.json idempotent và bảo toàn cài đặt cá nhân', () => {
    const os = require('os');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-cert-mac20-'));
    try {
      const settingsPath = path.join(tmpDir, 'User', 'settings.json');
      const backupPath = path.join(tmpDir, 'antigravity-settings-backup.json');
      const fakeBundle = path.join(tmpDir, 'combined-ca-bundle.pem');
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(
        settingsPath,
        JSON.stringify(
          {
            'editor.fontSize': 14,
            'http.proxyStrictSSL': true
          },
          null,
          4
        ),
        'utf8'
      );

      // MAC-21: ensureRootCA() không được gọi injectAntigravityIdeSettings()
      const injectSpy = jest.spyOn(CertManager, 'injectAntigravityIdeSettings');
      CertManager.ensureRootCA();
      expect(injectSpy).not.toHaveBeenCalled();
      injectSpy.mockRestore();

      // Tiêm settings lần 1 -> tạo backup 0o600
      const res1 = CertManager.injectAntigravityIdeSettings({
        settingsPaths: [settingsPath],
        backupPath,
        bundlePath: fakeBundle,
        skipBundleGeneration: true
      });
      expect(res1.updated).toBe(true);
      expect(CertManager.isAntigravitySettingsInjected({ settingsPaths: [settingsPath], bundlePath: fakeBundle })).toBe(true);
      expect(fs.existsSync(backupPath)).toBe(true);
      const stat = fs.statSync(backupPath);
      expect(stat.mode & 0o777).toBe(0o600);

      // Tiêm settings lần 2 -> backup phải idempotent (không bị ghi đè thành false)
      CertManager.injectAntigravityIdeSettings({
        settingsPaths: [settingsPath],
        backupPath,
        bundlePath: fakeBundle,
        skipBundleGeneration: true
      });
      const backupContent = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
      expect(backupContent[settingsPath].keys['http.proxyStrictSSL']).toEqual({ existed: true, value: true });
      expect(backupContent[settingsPath].keys['antigravity.caCertificates']).toEqual({ existed: false, value: null });

      // Khôi phục -> trả lại nguyên bản 100%
      const restored = CertManager.removeAntigravityIdeSettings({
        settingsPaths: [settingsPath],
        backupPath,
        bundlePath: fakeBundle
      });
      expect(restored.restored).toBe(true);
      expect(fs.existsSync(backupPath)).toBe(false);
      const finalSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      expect(finalSettings).toEqual({
        'editor.fontSize': 14,
        'http.proxyStrictSSL': true
      });
      expect(CertManager.isAntigravitySettingsInjected({ settingsPaths: [settingsPath], bundlePath: fakeBundle })).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('MAC-20 (Hermetic): removeSystemSslCertPem chỉ gỡ block Switch Google và từ chối ghi nếu số cert còn lại <= 50', () => {
    const os = require('os');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-syspem-mac20-'));
    try {
      const dummyCert = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
      const safePemPath = path.join(tmpDir, 'safe-cert.pem');
      const baseCerts = Array.from({ length: 55 }, (_, i) => `# Cert ${i}\n${dummyCert}`).join('\n');
      const injectedSafe = `${baseCerts}\n\n# BEGIN SWITCH-GOOGLE ROOT CA\n${dummyCert}\n# END SWITCH-GOOGLE ROOT CA\n`;
      fs.writeFileSync(safePemPath, injectedSafe, 'utf8');

      expect(CertManager.isSystemSslCertPemInjected({ sysCertPemPath: safePemPath, platform: 'darwin' })).toBe(true);
      const resSafe = CertManager.removeSystemSslCertPem({ sysCertPemPath: safePemPath, platform: 'darwin' });
      expect(resSafe.removed).toBe(true);
      expect(resSafe.remainingCerts).toBe(55);
      expect(CertManager.isSystemSslCertPemInjected({ sysCertPemPath: safePemPath, platform: 'darwin' })).toBe(false);

      // Safety guard: file chỉ còn <= 50 certs phải từ chối ghi đè
      const unsafePemPath = path.join(tmpDir, 'unsafe-cert.pem');
      const fewCerts = Array.from({ length: 10 }, (_, i) => `# Cert ${i}\n${dummyCert}`).join('\n');
      fs.writeFileSync(
        unsafePemPath,
        `${fewCerts}\n# BEGIN SWITCH-GOOGLE ROOT CA\n${dummyCert}\n# END SWITCH-GOOGLE ROOT CA\n`,
        'utf8'
      );
      const resUnsafe = CertManager.removeSystemSslCertPem({ sysCertPemPath: unsafePemPath, platform: 'darwin' });
      expect(resUnsafe.removed).toBe(false);
      expect(resUnsafe.remainingCerts).toBe(10);
      expect(resUnsafe.error).toContain('Safety guard');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
