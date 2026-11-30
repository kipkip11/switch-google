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
exports.CertManager = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const forge = __importStar(require("node-forge"));
class CertManager {
    static mitmDir = path.join(os.homedir(), '.config', 'switch-google', 'mitm');
    static caKeyPath = path.join(CertManager.mitmDir, 'rootCA.key');
    static caCertPath = path.join(CertManager.mitmDir, 'rootCA.crt');
    static certsDir = path.join(CertManager.mitmDir, 'certs');
    static getMitmDir() {
        return this.mitmDir;
    }
    static ensureRootCA() {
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
                const bc = cert.getExtension('basicConstraints');
                const ku = cert.getExtension('keyUsage');
                const isCa = bc && (bc.cA === true || bc.value?.indexOf('CA:TRUE') !== -1);
                const canSign = ku && (ku.keyCertSign === true || ku.value?.indexOf('Certificate Sign') !== -1);
                if (!isCa || !canSign) {
                    console.warn('[CertManager] Phát hiện Root CA cũ không đạt chuẩn CA:TRUE hoặc thiếu keyCertSign. Đang tự động tái tạo...');
                    needGenerateCA = true;
                    if (fs.existsSync(this.caKeyPath))
                        fs.unlinkSync(this.caKeyPath);
                    if (fs.existsSync(this.caCertPath))
                        fs.unlinkSync(this.caCertPath);
                    if (fs.existsSync(this.certsDir)) {
                        fs.rmSync(this.certsDir, { recursive: true, force: true });
                        fs.mkdirSync(this.certsDir, { recursive: true, mode: 0o700 });
                    }
                }
            }
            catch {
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
    static getCertForDomain(domain) {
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
    static isCertTrusted() {
        if (process.platform === 'darwin') {
            try {
                const { execSync } = require('child_process');
                if (!fs.existsSync(this.caCertPath))
                    return false;
                const currentSha = execSync(`openssl x509 -in "${this.caCertPath}" -noout -fingerprint -sha256 2>/dev/null || true`, { encoding: 'utf8' }).trim();
                const sysCerts = execSync(`security find-certificate -a -c "Switch Google Root CA" -p /Library/Keychains/System.keychain 2>/dev/null || true`, { encoding: 'utf8' });
                if (!sysCerts || !sysCerts.includes('BEGIN CERTIFICATE'))
                    return false;
                // Check fingerprint match between current caCert and system keychain certs
                const matchesFingerprint = sysCerts.split('-----END CERTIFICATE-----').some((block) => {
                    if (!block.includes('-----BEGIN CERTIFICATE-----'))
                        return false;
                    try {
                        const certText = `${block.trim()}\n-----END CERTIFICATE-----`;
                        const fp = execSync(`echo "${certText}" | openssl x509 -noout -fingerprint -sha256 2>/dev/null || true`, { encoding: 'utf8' }).trim();
                        return fp && fp === currentSha;
                    }
                    catch {
                        return false;
                    }
                });
                if (!matchesFingerprint)
                    return false;
                return execSync(`security verify-cert -c "${this.caCertPath}" -p ssl 2>&1 || true`, { encoding: 'utf8' }).includes('...certificate verification successful');
            }
            catch {
                return false;
            }
        }
        return fs.existsSync(this.caCertPath);
    }
    static getTrustCommand(platformOverride) {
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
exports.CertManager = CertManager;
