import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as tls from 'tls';
import * as crypto from 'crypto';
import * as forge from 'node-forge';

export class CertManager {
  private static mitmDir = path.join(os.homedir(), '.config', 'switch-google', 'mitm');
  private static caKeyPath = path.join(CertManager.mitmDir, 'rootCA.key');
  private static caCertPath = path.join(CertManager.mitmDir, 'rootCA.crt');
  private static combinedBundlePath = path.join(CertManager.mitmDir, 'combined-ca-bundle.pem');
  private static settingsBackupPath = path.join(CertManager.mitmDir, 'antigravity-settings-backup.json');
  private static certsDir = path.join(CertManager.mitmDir, 'certs');

  private static readonly INJECTED_SETTINGS_KEYS = [
    'antigravity.caCertificates',
    'geminicodeassist.agent.additionalTrustedCertificates',
    'http.proxyStrictSSL'
  ] as const;

  public static getMitmDir(): string {
    return this.mitmDir;
  }

  public static getCombinedCaBundlePath(): string {
    return this.combinedBundlePath;
  }

  public static getSettingsBackupPath(backupPathOverride?: string): string {
    return backupPathOverride || this.settingsBackupPath;
  }

  public static getAntigravitySettingsCandidates(customCandidates?: string[]): string[] {
    if (Array.isArray(customCandidates) && customCandidates.length > 0) {
      return customCandidates;
    }
    const home = os.homedir();
    const candidates = [
      path.join(home, 'Library', 'Application Support', 'Antigravity IDE', 'User', 'settings.json'),
      path.join(home, 'Library', 'Application Support', 'Antigravity', 'User', 'settings.json'),
      path.join(home, '.config', 'Antigravity IDE', 'User', 'settings.json'),
      path.join(home, '.config', 'Antigravity', 'User', 'settings.json')
    ];

    if (process.env.APPDATA) {
      candidates.push(
        path.join(process.env.APPDATA, 'Antigravity IDE', 'User', 'settings.json'),
        path.join(process.env.APPDATA, 'Antigravity', 'User', 'settings.json')
      );
    }
    return candidates;
  }

  public static ensureRootCA(): { key: Buffer; cert: Buffer } {
    if (!fs.existsSync(this.mitmDir)) {
      fs.mkdirSync(this.mitmDir, { recursive: true, mode: 0o700 });
    }
    if (!fs.existsSync(this.certsDir)) {
      fs.mkdirSync(this.certsDir, { recursive: true, mode: 0o700 });
    }

    let needGenerateCA = !fs.existsSync(this.caKeyPath) || !fs.existsSync(this.caCertPath);

    // Kiểm tra tính hợp lệ của Root CA: Bắt buộc phải là chuẩn X509v3 với basicConstraints CA:TRUE
    // để tương thích tuyệt đối với Go crypto/x509 trên Antigravity IDE
    if (!needGenerateCA) {
      try {
        const certPem = fs.readFileSync(this.caCertPath, 'utf8');
        const cert = forge.pki.certificateFromPem(certPem);
        const bc = cert.getExtension('basicConstraints') as any;
        const ku = cert.getExtension('keyUsage') as any;
        const isCa = bc && (bc.cA === true || bc.value?.indexOf('CA:TRUE') !== -1);
        const canSign = ku && (ku.keyCertSign === true || ku.value?.indexOf('Certificate Sign') !== -1);

        if (!isCa || !canSign) {
          console.warn('[CertManager] Phát hiện Root CA cũ không đạt chuẩn CA:TRUE hoặc thiếu keyCertSign. Đang tự động tái tạo...');
          needGenerateCA = true;
          if (fs.existsSync(this.caKeyPath)) fs.unlinkSync(this.caKeyPath);
          if (fs.existsSync(this.caCertPath)) fs.unlinkSync(this.caCertPath);
          if (fs.existsSync(this.certsDir)) {
            fs.rmSync(this.certsDir, { recursive: true, force: true });
            fs.mkdirSync(this.certsDir, { recursive: true, mode: 0o700 });
          }
        }
      } catch {
        needGenerateCA = true;
      }
    }

    if (needGenerateCA) {
      const pki = forge.pki;
      const keys = pki.rsa.generateKeyPair(2048);
      const cert = pki.createCertificate();
      cert.publicKey = keys.publicKey;
      cert.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(16));
      cert.validity.notBefore = new Date();
      cert.validity.notAfter = new Date();
      cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 10);

      const attrs = [
        { name: 'commonName', value: 'Switch Google Root CA' },
        { name: 'organizationName', value: 'SwitchGoogle' },
        { shortName: 'OU', value: 'LocalProxy' }
      ];
      cert.setSubject(attrs);
      cert.setIssuer(attrs);
      cert.setExtensions([
        { name: 'basicConstraints', cA: true, critical: true },
        { name: 'keyUsage', keyCertSign: true, cRLSign: true, digitalSignature: true, critical: true },
        { name: 'subjectKeyIdentifier' }
      ]);
      cert.sign(keys.privateKey, forge.md.sha256.create());

      const pemCert = pki.certificateToPem(cert);
      const pemKey = pki.privateKeyToPem(keys.privateKey);

      fs.writeFileSync(this.caKeyPath, pemKey, { encoding: 'utf8', mode: 0o600 });
      fs.writeFileSync(this.caCertPath, pemCert, { encoding: 'utf8', mode: 0o644 });
    }

    this.ensureCombinedCaBundle();

    return {
      key: fs.readFileSync(this.caKeyPath),
      cert: fs.readFileSync(this.caCertPath)
    };
  }

  public static computeCertFingerprints(certPem: string): {
    sha256: string;
    sha1: string;
    serialNumber: string;
  } | null {
    try {
      if (typeof (crypto as any).X509Certificate === 'function') {
        const x509 = new (crypto as any).X509Certificate(certPem);
        return {
          sha256: String(x509.fingerprint256 || '').toUpperCase(),
          sha1: String(x509.fingerprint || '').toUpperCase(),
          serialNumber: String(x509.serialNumber || '').toUpperCase()
        };
      }
    } catch (_) {}

    try {
      const cert = forge.pki.certificateFromPem(certPem);
      const asn1 = forge.pki.certificateToAsn1(cert);
      const derBytes = forge.asn1.toDer(asn1).getBytes();
      const sha256Hex = forge.md.sha256.create().update(derBytes).digest().toHex().toUpperCase();
      const sha1Hex = forge.md.sha1.create().update(derBytes).digest().toHex().toUpperCase();
      const formatColon = (hex: string) => hex.match(/.{1,2}/g)?.join(':') || hex;
      return {
        sha256: formatColon(sha256Hex),
        sha1: formatColon(sha1Hex),
        serialNumber: String(cert.serialNumber || '').toUpperCase()
      };
    } catch {
      return null;
    }
  }

  public static ensureCombinedCaBundle(platformOverride?: string): string {
    try {
      const rootCertPem = fs.existsSync(this.caCertPath) ? fs.readFileSync(this.caCertPath, 'utf8').trim() : '';
      if (!rootCertPem) return this.combinedBundlePath;

      const currentPlatform = platformOverride || process.platform;
      let systemBundle = '';
      if (currentPlatform !== 'win32') {
        const sysCandidates = ['/etc/ssl/cert.pem', '/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt'];
        for (const candidate of sysCandidates) {
          if (fs.existsSync(candidate)) {
            try {
              systemBundle = fs.readFileSync(candidate, 'utf8');
              break;
            } catch (_) {}
          }
        }
      }

      if (!systemBundle || !systemBundle.includes('-----BEGIN CERTIFICATE-----')) {
        systemBundle = (tls.rootCertificates || []).join('\n');
      }

      // Loại bỏ block SWITCH-GOOGLE cũ (nếu có) trước khi nối block mới
      const cleanedSys = systemBundle
        .replace(/# BEGIN SWITCH-GOOGLE ROOT CA[\s\S]*?# END SWITCH-GOOGLE ROOT CA\n?/g, '')
        .trim();

      const combinedContent = `${cleanedSys}\n\n# BEGIN SWITCH-GOOGLE ROOT CA\n${rootCertPem}\n# END SWITCH-GOOGLE ROOT CA\n`;

      let needWrite = true;
      if (!platformOverride && fs.existsSync(this.combinedBundlePath)) {
        try {
          const existing = fs.readFileSync(this.combinedBundlePath, 'utf8');
          if (existing.includes(rootCertPem) && existing.length >= cleanedSys.length) {
            needWrite = false;
          }
        } catch (_) {}
      }

      if (needWrite) {
        fs.writeFileSync(this.combinedBundlePath, combinedContent, { encoding: 'utf8', mode: 0o644 });
      }
    } catch (e: any) {
      console.warn('[CertManager] Không thể tạo combined-ca-bundle.pem:', e.message);
    }
    return this.combinedBundlePath;
  }

  public static isAntigravitySettingsInjected(options?: {
    settingsPaths?: string[];
    bundlePath?: string;
  }): boolean {
    const candidates = this.getAntigravitySettingsCandidates(options?.settingsPaths);
    const expectedBundle = options?.bundlePath || this.combinedBundlePath;

    for (const settingsPath of candidates) {
      if (!fs.existsSync(settingsPath)) continue;
      try {
        const raw = fs.readFileSync(settingsPath, 'utf8').trim();
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        const caCert = parsed['antigravity.caCertificates'];
        const extraCert = parsed['geminicodeassist.agent.additionalTrustedCertificates'];
        const strictSsl = parsed['http.proxyStrictSSL'];
        if (
          (typeof caCert === 'string' && (caCert === expectedBundle || caCert.includes('switch-google'))) ||
          (typeof extraCert === 'string' && (extraCert === expectedBundle || extraCert.includes('switch-google'))) ||
          (strictSsl === false && (typeof caCert === 'string' || typeof extraCert === 'string'))
        ) {
          return true;
        }
      } catch {
        // Ignore unparseable settings.json
      }
    }
    return false;
  }

  public static injectAntigravityIdeSettings(options?: {
    settingsPaths?: string[];
    backupPath?: string;
    bundlePath?: string;
    skipBundleGeneration?: boolean;
  }): { updated: boolean; settingsPath: string | null } {
    if (!options?.skipBundleGeneration) {
      this.ensureCombinedCaBundle();
    }
    const candidates = this.getAntigravitySettingsCandidates(options?.settingsPaths);
    const backupFile = this.getSettingsBackupPath(options?.backupPath);
    const bundlePath = options?.bundlePath || this.combinedBundlePath;

    let backupMap: Record<
      string,
      {
        injectedAt: string;
        keys: Record<string, { existed: boolean; value: any }>;
      }
    > = {};
    if (fs.existsSync(backupFile)) {
      try {
        const parsedBackup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
        if (parsedBackup && typeof parsedBackup === 'object') {
          backupMap = parsedBackup;
        }
      } catch (_) {}
    }

    let updatedAny = false;
    let firstUpdatedPath: string | null = null;
    let backupDirty = false;

    for (const settingsPath of candidates) {
      const userDir = path.dirname(settingsPath);
      const appDir = path.dirname(userDir);
      if (!options?.settingsPaths && !fs.existsSync(settingsPath) && !fs.existsSync(appDir)) {
        continue;
      }

      try {
        if (!fs.existsSync(userDir)) {
          fs.mkdirSync(userDir, { recursive: true });
        }

        let currentSettings: Record<string, any> = {};
        if (fs.existsSync(settingsPath)) {
          const raw = fs.readFileSync(settingsPath, 'utf8').trim();
          if (raw) {
            currentSettings = JSON.parse(raw);
          }
        }

        // Idempotent Backup: chỉ lưu trạng thái gốc của 3 khóa nếu chưa có backup cho file này
        if (!backupMap[settingsPath]) {
          const snapshotKeys: Record<string, { existed: boolean; value: any }> = {};
          for (const key of this.INJECTED_SETTINGS_KEYS) {
            const existed = Object.prototype.hasOwnProperty.call(currentSettings, key);
            snapshotKeys[key] = { existed, value: existed ? currentSettings[key] : null };
          }
          backupMap[settingsPath] = {
            injectedAt: new Date().toISOString(),
            keys: snapshotKeys
          };
          backupDirty = true;
        }

        const needUpdate =
          currentSettings['antigravity.caCertificates'] !== bundlePath ||
          currentSettings['geminicodeassist.agent.additionalTrustedCertificates'] !== bundlePath ||
          currentSettings['http.proxyStrictSSL'] !== false;

        if (needUpdate) {
          currentSettings['antigravity.caCertificates'] = bundlePath;
          currentSettings['geminicodeassist.agent.additionalTrustedCertificates'] = bundlePath;
          currentSettings['http.proxyStrictSSL'] = false;

          fs.writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 4) + '\n', {
            encoding: 'utf8',
            mode: 0o644
          });
        }

        updatedAny = true;
        if (!firstUpdatedPath) firstUpdatedPath = settingsPath;
      } catch (e: any) {
        console.warn(`[CertManager] Không thể cập nhật settings.json tại ${settingsPath}:`, e.message);
      }
    }

    if (backupDirty) {
      try {
        const backupDir = path.dirname(backupFile);
        if (!fs.existsSync(backupDir)) {
          fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
        }
        fs.writeFileSync(backupFile, JSON.stringify(backupMap, null, 2), {
          encoding: 'utf8',
          mode: 0o600
        });
      } catch (e: any) {
        console.warn('[CertManager] Không thể lưu backup settings.json:', e.message);
      }
    }

    return { updated: updatedAny, settingsPath: firstUpdatedPath };
  }

  public static removeAntigravityIdeSettings(options?: {
    settingsPaths?: string[];
    backupPath?: string;
    bundlePath?: string;
  }): { restored: boolean; restoredPaths: string[]; errors: string[] } {
    const candidates = this.getAntigravitySettingsCandidates(options?.settingsPaths);
    const backupFile = this.getSettingsBackupPath(options?.backupPath);
    const expectedBundle = options?.bundlePath || this.combinedBundlePath;

    let backupMap: Record<
      string,
      {
        injectedAt: string;
        keys: Record<string, { existed: boolean; value: any }>;
      }
    > = {};
    const hasBackupFile = fs.existsSync(backupFile);
    if (hasBackupFile) {
      try {
        const parsedBackup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
        if (parsedBackup && typeof parsedBackup === 'object') {
          backupMap = parsedBackup;
        }
      } catch (_) {}
    }

    const allPaths = Array.from(new Set([...candidates, ...Object.keys(backupMap)]));
    const restoredPaths: string[] = [];
    const errors: string[] = [];

    for (const settingsPath of allPaths) {
      if (!fs.existsSync(settingsPath)) continue;
      try {
        const raw = fs.readFileSync(settingsPath, 'utf8').trim();
        if (!raw) continue;
        const currentSettings = JSON.parse(raw);
        let modified = false;
        const entryBackup = backupMap[settingsPath];

        if (entryBackup && entryBackup.keys) {
          for (const key of this.INJECTED_SETTINGS_KEYS) {
            const orig = entryBackup.keys[key];
            if (!orig) continue;
            if (orig.existed) {
              if (currentSettings[key] !== orig.value) {
                currentSettings[key] = orig.value;
                modified = true;
              }
            } else if (Object.prototype.hasOwnProperty.call(currentSettings, key)) {
              delete currentSettings[key];
              modified = true;
            }
          }
        } else {
          // Không có file backup (trường hợp đã bị tiêm trước phiên bản này):
          // Chỉ gỡ các khóa do switch-google tiêm, giữ nguyên mọi cài đặt cá nhân khác
          const caCert = currentSettings['antigravity.caCertificates'];
          const extraCert = currentSettings['geminicodeassist.agent.additionalTrustedCertificates'];
          const hasSwitchGoogleCa =
            (typeof caCert === 'string' && (caCert === expectedBundle || caCert.includes('switch-google'))) ||
            (typeof extraCert === 'string' && (extraCert === expectedBundle || extraCert.includes('switch-google')));

          if (typeof caCert === 'string' && (caCert === expectedBundle || caCert.includes('switch-google'))) {
            delete currentSettings['antigravity.caCertificates'];
            modified = true;
          }
          if (typeof extraCert === 'string' && (extraCert === expectedBundle || extraCert.includes('switch-google'))) {
            delete currentSettings['geminicodeassist.agent.additionalTrustedCertificates'];
            modified = true;
          }
          if (hasSwitchGoogleCa && currentSettings['http.proxyStrictSSL'] === false) {
            delete currentSettings['http.proxyStrictSSL'];
            modified = true;
          }
        }

        if (modified) {
          fs.writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 4) + '\n', {
            encoding: 'utf8',
            mode: 0o644
          });
          restoredPaths.push(settingsPath);
        }
      } catch (e: any) {
        errors.push(`${settingsPath}: ${e?.message || 'JSON parse error'}`);
      }
    }

    if (hasBackupFile && errors.length === 0) {
      try {
        fs.unlinkSync(backupFile);
      } catch (_) {}
    }

    return {
      restored: errors.length === 0,
      restoredPaths,
      errors
    };
  }

  public static isSystemSslCertPemInjected(options?: {
    sysCertPemPath?: string;
    platform?: string;
  }): boolean {
    const currentPlatform = options?.platform || process.platform;
    if (currentPlatform !== 'darwin' && currentPlatform !== 'linux') return false;
    const targetPath = options?.sysCertPemPath || '/etc/ssl/cert.pem';
    try {
      if (!fs.existsSync(targetPath)) return false;
      const content = fs.readFileSync(targetPath, 'utf8');
      return content.includes('# BEGIN SWITCH-GOOGLE ROOT CA') || content.includes('# END SWITCH-GOOGLE ROOT CA');
    } catch {
      return false;
    }
  }

  public static syncSystemSslCertPem(options?: {
    sysCertPemPath?: string;
    caCertPath?: string;
    platform?: string;
  }): boolean {
    const currentPlatform = options?.platform || process.platform;
    if (currentPlatform !== 'darwin' && currentPlatform !== 'linux') return false;
    const sysCertPemPath = options?.sysCertPemPath || '/etc/ssl/cert.pem';
    const caPath = options?.caCertPath || this.caCertPath;
    if (!fs.existsSync(sysCertPemPath) || !fs.existsSync(caPath)) return false;

    try {
      const rootCertPem = fs.readFileSync(caPath, 'utf8').trim();
      const currentSysPem = fs.readFileSync(sysCertPemPath, 'utf8');

      // Kiểm tra idempotent: nếu đã chứa đúng cert hiện tại thì không ghi lại
      if (currentSysPem.includes(rootCertPem)) {
        return true;
      }

      const cleaned = currentSysPem
        .replace(/\n*# BEGIN SWITCH-GOOGLE ROOT CA[\s\S]*?# END SWITCH-GOOGLE ROOT CA\n*/g, '\n')
        .trimEnd();

      const updatedPem = `${cleaned}\n\n# BEGIN SWITCH-GOOGLE ROOT CA\n${rootCertPem}\n# END SWITCH-GOOGLE ROOT CA\n`;
      fs.writeFileSync(sysCertPemPath, updatedPem, { encoding: 'utf8' });
      return true;
    } catch {
      return false;
    }
  }

  public static getRemoveSystemSslCertPemCommand(platformOverride?: string): string {
    const platform = platformOverride || process.platform;
    if (platform === 'darwin') {
      return `sudo sed -i '' '/# BEGIN SWITCH-GOOGLE ROOT CA/,/# END SWITCH-GOOGLE ROOT CA/d' /etc/ssl/cert.pem`;
    }
    if (platform === 'linux') {
      return `sudo sed -i '/# BEGIN SWITCH-GOOGLE ROOT CA/,/# END SWITCH-GOOGLE ROOT CA/d' /etc/ssl/cert.pem`;
    }
    return '';
  }

  public static removeSystemSslCertPem(options?: {
    sysCertPemPath?: string;
    platform?: string;
  }): {
    removed: boolean;
    hadBlock: boolean;
    remainingCerts: number;
    needsSudo: boolean;
    command: string;
    error?: string;
  } {
    const currentPlatform = options?.platform || process.platform;
    const command = this.getRemoveSystemSslCertPemCommand(currentPlatform);
    if (currentPlatform !== 'darwin' && currentPlatform !== 'linux') {
      return { removed: true, hadBlock: false, remainingCerts: 0, needsSudo: false, command };
    }

    const sysCertPemPath = options?.sysCertPemPath || '/etc/ssl/cert.pem';
    try {
      if (!fs.existsSync(sysCertPemPath)) {
        return { removed: true, hadBlock: false, remainingCerts: 0, needsSudo: false, command };
      }

      const currentSysPem = fs.readFileSync(sysCertPemPath, 'utf8');
      const hadBlock =
        currentSysPem.includes('# BEGIN SWITCH-GOOGLE ROOT CA') ||
        currentSysPem.includes('# END SWITCH-GOOGLE ROOT CA');

      if (!hadBlock) {
        const currentCount = currentSysPem.split('-----BEGIN CERTIFICATE-----').length - 1;
        return { removed: true, hadBlock: false, remainingCerts: currentCount, needsSudo: false, command };
      }

      const cleaned =
        currentSysPem
          .replace(/\r?\n*# BEGIN SWITCH-GOOGLE ROOT CA[\s\S]*?# END SWITCH-GOOGLE ROOT CA\r?\n*/g, '\n')
          .trimEnd() + '\n';

      // Khóa an toàn Data Safety == 100/100: Bắt buộc còn > 50 chứng chỉ gốc hệ điều hành trước khi ghi lại
      const remainingCerts = cleaned.split('-----BEGIN CERTIFICATE-----').length - 1;
      if (remainingCerts <= 50) {
        return {
          removed: false,
          hadBlock: true,
          remainingCerts,
          needsSudo: false,
          command,
          error: `Safety guard triggered: chỉ còn ${remainingCerts} chứng chỉ (yêu cầu > 50) trong ${sysCertPemPath}`
        };
      }

      fs.writeFileSync(sysCertPemPath, cleaned, { encoding: 'utf8' });
      return { removed: true, hadBlock: true, remainingCerts, needsSudo: false, command };
    } catch (err: any) {
      const code = err?.code || '';
      const needsSudo = code === 'EACCES' || code === 'EPERM';
      return {
        removed: false,
        hadBlock: true,
        remainingCerts: 0,
        needsSudo,
        command,
        error: err?.message || 'Không thể gỡ block Root CA khỏi /etc/ssl/cert.pem'
      };
    }
  }

  public static getCertForDomain(domain: string): { key: Buffer; cert: Buffer } {
    const root = this.ensureRootCA();
    const domainKey = path.join(this.certsDir, `${domain}.key`);
    const domainCert = path.join(this.certsDir, `${domain}.crt`);

    if (fs.existsSync(domainKey) && fs.existsSync(domainCert)) {
      return {
        key: fs.readFileSync(domainKey),
        cert: fs.readFileSync(domainCert)
      };
    }

    const pki = forge.pki;
    const caCert = pki.certificateFromPem(root.cert.toString('utf8'));
    const caKey = pki.privateKeyFromPem(root.key.toString('utf8'));

    const keys = pki.rsa.generateKeyPair(2048);
    const cert = pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = '02' + forge.util.bytesToHex(forge.random.getBytesSync(16));
    cert.validity.notBefore = new Date();
    cert.validity.notAfter = new Date();
    cert.validity.notAfter.setDate(cert.validity.notBefore.getDate() + 825);

    const domainAttrs = [
      { name: 'commonName', value: domain },
      { name: 'organizationName', value: 'SwitchGoogle' }
    ];
    cert.setSubject(domainAttrs);
    cert.setIssuer(caCert.subject.attributes);
    cert.setExtensions([
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, dataEncipherment: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: domain },
          { type: 2, value: `*.${domain}` },
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' }
        ]
      }
    ]);
    cert.sign(caKey, forge.md.sha256.create());

    const pemCert = pki.certificateToPem(cert);
    const pemKey = pki.privateKeyToPem(keys.privateKey);

    fs.writeFileSync(domainKey, pemKey, { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(domainCert, pemCert, { encoding: 'utf8', mode: 0o644 });

    return {
      key: fs.readFileSync(domainKey),
      cert: fs.readFileSync(domainCert)
    };
  }

  public static checkKeychainSyncStatus(platformOverride?: string): {
    synced: boolean;
    diskFingerprint: string | null;
    keychainFingerprint: string | null;
  } {
    if (!fs.existsSync(this.caCertPath)) {
      return { synced: false, diskFingerprint: null, keychainFingerprint: null };
    }

    const certPem = fs.readFileSync(this.caCertPath, 'utf8');
    const fps = this.computeCertFingerprints(certPem);
    const diskFingerprint = fps ? fps.sha256 : null;
    const currentPlatform = platformOverride || process.platform;

    if (currentPlatform === 'darwin') {
      try {
        const { execSync } = require('child_process');
        if (!diskFingerprint) {
          return { synced: false, diskFingerprint: null, keychainFingerprint: null };
        }

        const sysCerts = execSync(
          `security find-certificate -a -c "Switch Google Root CA" -p /Library/Keychains/System.keychain 2>/dev/null || true`,
          { encoding: 'utf8' }
        );
        if (!sysCerts || !sysCerts.includes('BEGIN CERTIFICATE')) {
          return { synced: false, diskFingerprint, keychainFingerprint: null };
        }

        let matchedFp: string | null = null;
        let lastFp: string | null = null;

        for (const block of sysCerts.split('-----END CERTIFICATE-----')) {
          if (!block.includes('-----BEGIN CERTIFICATE-----')) continue;
          try {
            const certText = `${block.trim()}\n-----END CERTIFICATE-----`;
            const blockFp = this.computeCertFingerprints(certText)?.sha256 || null;
            if (blockFp) {
              lastFp = blockFp;
              if (blockFp === diskFingerprint) {
                matchedFp = blockFp;
                break;
              }
            }
          } catch {
            // ignore malformed cert block
          }
        }

        const keychainFingerprint = matchedFp || lastFp;
        if (!matchedFp) {
          return { synced: false, diskFingerprint, keychainFingerprint };
        }

        const verified = execSync(
          `security verify-cert -c "${this.caCertPath}" -p ssl 2>&1 || true`,
          { encoding: 'utf8' }
        ).includes('...certificate verification successful');

        return {
          synced: verified,
          diskFingerprint,
          keychainFingerprint
        };
      } catch {
        return { synced: false, diskFingerprint, keychainFingerprint: null };
      }
    }

    if (currentPlatform === 'win32') {
      try {
        if (!fps || !diskFingerprint) {
          return { synced: false, diskFingerprint: null, keychainFingerprint: null };
        }
        const { execSync } = require('child_process');
        const sha1Compact = fps.sha1.replace(/:/g, '').toUpperCase();
        const sha256Compact = fps.sha256.replace(/:/g, '').toUpperCase();
        const serialCompact = fps.serialNumber.replace(/:/g, '').toUpperCase();

        let storeOutput = '';
        try {
          storeOutput += execSync('certutil -user -verifystore "ROOT" "Switch Google Root CA"', {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
          });
        } catch (_) {}

        try {
          storeOutput += '\n' + execSync('certutil -verifystore "ROOT" "Switch Google Root CA"', {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
          });
        } catch (_) {}

        const normalizedOut = storeOutput.replace(/[\s:-]/g, '').toUpperCase();
        const matched =
          (sha1Compact.length > 0 && normalizedOut.includes(sha1Compact)) ||
          (sha256Compact.length > 0 && normalizedOut.includes(sha256Compact)) ||
          (serialCompact.length > 4 && normalizedOut.includes(serialCompact));

        return {
          synced: matched,
          diskFingerprint,
          keychainFingerprint: matched ? diskFingerprint : null
        };
      } catch {
        return { synced: false, diskFingerprint, keychainFingerprint: null };
      }
    }

    return {
      synced: fs.existsSync(this.caCertPath),
      diskFingerprint: diskFingerprint || 'non-darwin',
      keychainFingerprint: diskFingerprint || 'non-darwin'
    };
  }

  public static syncRootCAToKeychain(
    platformOverride?: string,
    options?: { injectIde?: boolean }
  ): {
    success: boolean;
    synced: boolean;
    message: string;
    diskFingerprint: string | null;
    keychainFingerprint: string | null;
    combinedBundlePath?: string;
    systemCertPemSynced?: boolean;
  } {
    this.ensureRootCA();
    const currentPlatform = platformOverride || process.platform;
    const shouldInjectIde = options?.injectIde === true;
    const combinedBundlePath = this.ensureCombinedCaBundle(currentPlatform);
    if (shouldInjectIde) {
      try {
        this.injectAntigravityIdeSettings();
      } catch (_) {}
    }
    let systemCertPemSynced = shouldInjectIde ? this.syncSystemSslCertPem() : false;

    if (currentPlatform === 'darwin') {
      try {
        const { execSync } = require('child_process');
        if (typeof process.getuid === 'function' && process.getuid() === 0) {
          execSync(
            `security delete-certificate -c "Switch Google Root CA" /Library/Keychains/System.keychain 2>/dev/null || true`,
            { stdio: 'ignore' }
          );
          execSync(
            `security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "${this.caCertPath}"`,
            { stdio: 'ignore' }
          );
          if (shouldInjectIde) {
            systemCertPemSynced = this.syncSystemSslCertPem();
          }
        } else {
          // Thêm vào user login keychain không cần quyền root/sudo
          const loginKeychain = `${process.env.HOME || ''}/Library/Keychains/login.keychain-db`;
          try {
            execSync(
              `security add-trusted-cert -r trustRoot -k "${loginKeychain}" "${this.caCertPath}"`,
              { stdio: 'ignore' }
            );
          } catch {
            execSync(this.getTrustCommand('darwin'), { stdio: 'ignore' });
          }
        }
      } catch (e: any) {
        const st = this.checkKeychainSyncStatus('darwin');
        return {
          success: st.synced,
          synced: st.synced,
          message: st.synced
            ? 'Chứng chỉ Root CA đã được đồng bộ trong System Keychain.'
            : `Không thể tự động ghi vào System Keychain (${e.message || 'cần quyền root/sudo'}). Vui lòng chạy lệnh: ${this.getTrustCommand('darwin')}`,
          diskFingerprint: st.diskFingerprint,
          keychainFingerprint: st.keychainFingerprint,
          combinedBundlePath,
          systemCertPemSynced
        };
      }
    } else if (currentPlatform === 'win32') {
      try {
        const { execSync } = require('child_process');
        try {
          execSync(`certutil -user -addstore -f "ROOT" "${this.caCertPath}"`, { stdio: 'ignore' });
        } catch {
          execSync(`certutil -addstore -f "ROOT" "${this.caCertPath}"`, { stdio: 'ignore' });
        }
      } catch (e: any) {
        const st = this.checkKeychainSyncStatus('win32');
        return {
          success: st.synced,
          synced: st.synced,
          message: st.synced
            ? 'Chứng chỉ Root CA đã được đồng bộ vào Windows Certificate Store.'
            : `Không thể tự động ghi vào Windows Certificate Store (${e.message || 'cần quyền Admin'}). Vui lòng chạy lệnh: ${this.getTrustCommand('win32')}`,
          diskFingerprint: st.diskFingerprint,
          keychainFingerprint: st.keychainFingerprint,
          combinedBundlePath,
          systemCertPemSynced
        };
      }
    }

    const status = this.checkKeychainSyncStatus(currentPlatform);
    return {
      success: status.synced,
      synced: status.synced,
      message: status.synced
        ? 'Đã đồng bộ chứng chỉ Root CA vào System Trust Store và CA Bundle thành công!'
        : 'Chứng chỉ Root CA vẫn chưa khớp với System Trust Store.',
      diskFingerprint: status.diskFingerprint,
      keychainFingerprint: status.keychainFingerprint,
      combinedBundlePath,
      systemCertPemSynced
    };
  }

  public static isCertTrusted(): boolean {
    return this.checkKeychainSyncStatus().synced;
  }

  public static getTrustCommand(platformOverride?: string): string {
    const platform = platformOverride || process.platform;
    if (platform === 'darwin') {
      const loginKeychain = `${process.env.HOME || ''}/Library/Keychains/login.keychain-db`;
      return `security add-trusted-cert -r trustRoot -k "${loginKeychain}" "${this.caCertPath}" || (sudo security delete-certificate -c "Switch Google Root CA" /Library/Keychains/System.keychain 2>/dev/null || true; sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "${this.caCertPath}" && sudo sh -c 'grep -q "Switch Google Root CA" /etc/ssl/cert.pem 2>/dev/null || (printf "\\n# BEGIN SWITCH-GOOGLE ROOT CA\\n" >> /etc/ssl/cert.pem && cat "${this.caCertPath}" >> /etc/ssl/cert.pem && printf "\\n# END SWITCH-GOOGLE ROOT CA\\n" >> /etc/ssl/cert.pem)')`;
    }
    if (platform === 'linux') {
      return `sudo cp "${this.caCertPath}" /usr/local/share/ca-certificates/switch-google.crt && sudo update-ca-certificates`;
    }
    // Windows: Tương thích 100% PowerShell 5.1 (không dùng toán tử ||); ưu tiên Machine Root Store khi chạy Admin
    return `certutil -addstore -f "ROOT" "${this.caCertPath}"; if ($LASTEXITCODE -ne 0) { certutil -user -addstore -f "ROOT" "${this.caCertPath}" }`;
  }

  /**
   * Sinh lệnh gỡ sạch chứng chỉ Switch Google Root CA khỏi Trust Store hệ thống & user
   * phục vụ tính năng "Khôi phục lại ban đầu" đa nền tảng (macOS / Windows / Linux).
   */
  public static getRemoveRootCACommand(platformOverride?: string): string {
    const platform = platformOverride || process.platform;
    if (platform === 'darwin') {
      const loginKeychain = `${process.env.HOME || ''}/Library/Keychains/login.keychain-db`;
      return `(security delete-certificate -c "Switch Google Root CA" "${loginKeychain}" 2>/dev/null || true) && (sudo security delete-certificate -c "Switch Google Root CA" /Library/Keychains/System.keychain 2>/dev/null || true) && (${this.getRemoveSystemSslCertPemCommand('darwin')} 2>/dev/null || true)`;
    }
    if (platform === 'linux') {
      return `(sudo rm -f /usr/local/share/ca-certificates/switch-google.crt 2>/dev/null || true) && (sudo update-ca-certificates 2>/dev/null || true) && (${this.getRemoveSystemSslCertPemCommand('linux')} 2>/dev/null || true)`;
    }
    // Windows PowerShell 5.1 compatible
    return `certutil -delstore "ROOT" "Switch Google Root CA"; certutil -user -delstore "ROOT" "Switch Google Root CA"`;
  }

  /**
   * Thử gỡ chứng chỉ Switch Google Root CA ở mức user (không yêu cầu quyền Admin/sudo).
   * Trả về true nếu không còn lỗi ở mức user; phần System/Machine store vẫn cần lệnh Admin/sudo nếu đã cài vào đó.
   */
  public static removeUserRootCA(platformOverride?: string): { attempted: boolean; removedUserCert: boolean } {
    const platform = platformOverride || process.platform;
    try {
      const { execSync } = require('child_process');
      if (platform === 'darwin') {
        const loginKeychain = `${process.env.HOME || ''}/Library/Keychains/login.keychain-db`;
        execSync(`security delete-certificate -c "Switch Google Root CA" "${loginKeychain}" 2>/dev/null || true`, {
          stdio: 'ignore'
        });
        return { attempted: true, removedUserCert: true };
      }
      if (platform === 'win32') {
        execSync(`certutil -user -delstore "ROOT" "Switch Google Root CA"`, { stdio: 'ignore' });
        return { attempted: true, removedUserCert: true };
      }
    } catch {
      return { attempted: true, removedUserCert: false };
    }
    return { attempted: false, removedUserCert: false };
  }
}
