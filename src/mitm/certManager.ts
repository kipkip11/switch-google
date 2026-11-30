import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as forge from 'node-forge';

export class CertManager {
  private static mitmDir = path.join(os.homedir(), '.config', 'switch-google', 'mitm');
  private static caKeyPath = path.join(CertManager.mitmDir, 'rootCA.key');
  private static caCertPath = path.join(CertManager.mitmDir, 'rootCA.crt');
  private static certsDir = path.join(CertManager.mitmDir, 'certs');

  public static getMitmDir(): string {
    return this.mitmDir;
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

    return {
      key: fs.readFileSync(this.caKeyPath),
      cert: fs.readFileSync(this.caCertPath)
    };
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

  public static isCertTrusted(): boolean {
    if (process.platform === 'darwin') {
      try {
        const { execSync } = require('child_process');
        if (!fs.existsSync(this.caCertPath)) return false;
        const currentSha = execSync(`openssl x509 -in "${this.caCertPath}" -noout -fingerprint -sha256 2>/dev/null || true`, { encoding: 'utf8' }).trim();
        const sysCerts = execSync(`security find-certificate -a -c "Switch Google Root CA" -p /Library/Keychains/System.keychain 2>/dev/null || true`, { encoding: 'utf8' });
        if (!sysCerts || !sysCerts.includes('BEGIN CERTIFICATE')) return false;

        // Check fingerprint match between current caCert and system keychain certs
        const matchesFingerprint = sysCerts.split('-----END CERTIFICATE-----').some((block: string) => {
          if (!block.includes('-----BEGIN CERTIFICATE-----')) return false;
          try {
            const certText = `${block.trim()}\n-----END CERTIFICATE-----`;
            const fp = execSync(`echo "${certText}" | openssl x509 -noout -fingerprint -sha256 2>/dev/null || true`, { encoding: 'utf8' }).trim();
            return fp && fp === currentSha;
          } catch {
            return false;
          }
        });

        if (!matchesFingerprint) return false;

        return execSync(`security verify-cert -c "${this.caCertPath}" -p ssl 2>&1 || true`, { encoding: 'utf8' }).includes('...certificate verification successful');
      } catch {
        return false;
      }
    }
    return fs.existsSync(this.caCertPath);
  }

  public static getTrustCommand(platformOverride?: string): string {
    const platform = platformOverride || process.platform;
    if (platform === 'darwin') {
      return `sudo security delete-certificate -c "Switch Google Root CA" /Library/Keychains/System.keychain 2>/dev/null || true; sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "${this.caCertPath}"`;
    }
    if (platform === 'linux') {
      return `sudo cp "${this.caCertPath}" /usr/local/share/ca-certificates/switch-google.crt && sudo update-ca-certificates`;
    }
    // Windows: Sử dụng certutil (yêu cầu quyền Admin)
    return `certutil -addstore -f "ROOT" "${this.caCertPath}"`;
  }
}
