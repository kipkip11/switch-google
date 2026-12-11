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
const tls = __importStar(require("tls"));
const crypto = __importStar(require("crypto"));
const forge = __importStar(require("node-forge"));
class CertManager {
    static mitmDir = path.join(os.homedir(), '.config', 'switch-google', 'mitm');
    static caKeyPath = path.join(CertManager.mitmDir, 'rootCA.key');
    static caCertPath = path.join(CertManager.mitmDir, 'rootCA.crt');
    static combinedBundlePath = path.join(CertManager.mitmDir, 'combined-ca-bundle.pem');
    static settingsBackupPath = path.join(CertManager.mitmDir, 'antigravity-settings-backup.json');
    static certsDir = path.join(CertManager.mitmDir, 'certs');
    static INJECTED_SETTINGS_KEYS = [
        'antigravity.caCertificates',
        'geminicodeassist.agent.additionalTrustedCertificates',
        'http.proxyStrictSSL'
    ];
    static getMitmDir() {
        return this.mitmDir;
    }
    static getCombinedCaBundlePath() {
        return this.combinedBundlePath;
    }
    static getSettingsBackupPath(backupPathOverride) {
        return backupPathOverride || this.settingsBackupPath;
    }
    static getAntigravitySettingsCandidates(customCandidates) {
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
            candidates.push(path.join(process.env.APPDATA, 'Antigravity IDE', 'User', 'settings.json'), path.join(process.env.APPDATA, 'Antigravity', 'User', 'settings.json'));
        }
        return candidates;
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
        this.ensureCombinedCaBundle();
        return {
            key: fs.readFileSync(this.caKeyPath),
            cert: fs.readFileSync(this.caCertPath)
        };
    }
    static computeCertFingerprints(certPem) {
        try {
            if (typeof crypto.X509Certificate === 'function') {
                const x509 = new crypto.X509Certificate(certPem);
                return {
                    sha256: String(x509.fingerprint256 || '').toUpperCase(),
                    sha1: String(x509.fingerprint || '').toUpperCase(),
                    serialNumber: String(x509.serialNumber || '').toUpperCase()
                };
            }
        }
        catch (_) { }
        try {
            const cert = forge.pki.certificateFromPem(certPem);
            const asn1 = forge.pki.certificateToAsn1(cert);
            const derBytes = forge.asn1.toDer(asn1).getBytes();
            const sha256Hex = forge.md.sha256.create().update(derBytes).digest().toHex().toUpperCase();
            const sha1Hex = forge.md.sha1.create().update(derBytes).digest().toHex().toUpperCase();
            const formatColon = (hex) => hex.match(/.{1,2}/g)?.join(':') || hex;
            return {
                sha256: formatColon(sha256Hex),
                sha1: formatColon(sha1Hex),
                serialNumber: String(cert.serialNumber || '').toUpperCase()
            };
        }
        catch {
            return null;
        }
    }
    static ensureCombinedCaBundle(platformOverride) {
        try {
            const rootCertPem = fs.existsSync(this.caCertPath) ? fs.readFileSync(this.caCertPath, 'utf8').trim() : '';
            if (!rootCertPem)
                return this.combinedBundlePath;
            const currentPlatform = platformOverride || process.platform;
            let systemBundle = '';
            if (currentPlatform !== 'win32') {
                const sysCandidates = ['/etc/ssl/cert.pem', '/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt'];
                for (const candidate of sysCandidates) {
                    if (fs.existsSync(candidate)) {
                        try {
                            systemBundle = fs.readFileSync(candidate, 'utf8');
                            break;
                        }
                        catch (_) { }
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
                }
                catch (_) { }
            }
            if (needWrite) {
                fs.writeFileSync(this.combinedBundlePath, combinedContent, { encoding: 'utf8', mode: 0o644 });
            }
        }
        catch (e) {
            console.warn('[CertManager] Không thể tạo combined-ca-bundle.pem:', e.message);
        }
        return this.combinedBundlePath;
    }
    static isAntigravitySettingsInjected(options) {
        const candidates = this.getAntigravitySettingsCandidates(options?.settingsPaths);
        const expectedBundle = options?.bundlePath || this.combinedBundlePath;
        for (const settingsPath of candidates) {
            if (!fs.existsSync(settingsPath))
                continue;
            try {
                const raw = fs.readFileSync(settingsPath, 'utf8').trim();
                if (!raw)
                    continue;
                const parsed = JSON.parse(raw);
                const caCert = parsed['antigravity.caCertificates'];
                const extraCert = parsed['geminicodeassist.agent.additionalTrustedCertificates'];
                const strictSsl = parsed['http.proxyStrictSSL'];
                if ((typeof caCert === 'string' && (caCert === expectedBundle || caCert.includes('switch-google'))) ||
                    (typeof extraCert === 'string' && (extraCert === expectedBundle || extraCert.includes('switch-google'))) ||
                    (strictSsl === false && (typeof caCert === 'string' || typeof extraCert === 'string'))) {
                    return true;
                }
            }
            catch {
                // Ignore unparseable settings.json
            }
        }
        return false;
    }
    static injectAntigravityIdeSettings(options) {
        if (!options?.skipBundleGeneration) {
            this.ensureCombinedCaBundle();
        }
        const candidates = this.getAntigravitySettingsCandidates(options?.settingsPaths);
        const backupFile = this.getSettingsBackupPath(options?.backupPath);
        const bundlePath = options?.bundlePath || this.combinedBundlePath;
        let backupMap = {};
        if (fs.existsSync(backupFile)) {
            try {
                const parsedBackup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
                if (parsedBackup && typeof parsedBackup === 'object') {
                    backupMap = parsedBackup;
                }
            }
            catch (_) { }
        }
        let updatedAny = false;
        let firstUpdatedPath = null;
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
                let currentSettings = {};
                if (fs.existsSync(settingsPath)) {
                    const raw = fs.readFileSync(settingsPath, 'utf8').trim();
                    if (raw) {
                        currentSettings = JSON.parse(raw);
                    }
                }
                // Idempotent Backup: chỉ lưu trạng thái gốc của 3 khóa nếu chưa có backup cho file này
                if (!backupMap[settingsPath]) {
                    const snapshotKeys = {};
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
                const needUpdate = currentSettings['antigravity.caCertificates'] !== bundlePath ||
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
                if (!firstUpdatedPath)
                    firstUpdatedPath = settingsPath;
            }
            catch (e) {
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
            }
            catch (e) {
                console.warn('[CertManager] Không thể lưu backup settings.json:', e.message);
            }
        }
        return { updated: updatedAny, settingsPath: firstUpdatedPath };
    }
    static removeAntigravityIdeSettings(options) {
        const candidates = this.getAntigravitySettingsCandidates(options?.settingsPaths);
        const backupFile = this.getSettingsBackupPath(options?.backupPath);
        const expectedBundle = options?.bundlePath || this.combinedBundlePath;
        let backupMap = {};
        const hasBackupFile = fs.existsSync(backupFile);
        if (hasBackupFile) {
            try {
                const parsedBackup = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
                if (parsedBackup && typeof parsedBackup === 'object') {
                    backupMap = parsedBackup;
                }
            }
            catch (_) { }
        }
        const allPaths = Array.from(new Set([...candidates, ...Object.keys(backupMap)]));
        const restoredPaths = [];
        const errors = [];
        for (const settingsPath of allPaths) {
            if (!fs.existsSync(settingsPath))
                continue;
            try {
                const raw = fs.readFileSync(settingsPath, 'utf8').trim();
                if (!raw)
                    continue;
                const currentSettings = JSON.parse(raw);
                let modified = false;
                const entryBackup = backupMap[settingsPath];
                if (entryBackup && entryBackup.keys) {
                    for (const key of this.INJECTED_SETTINGS_KEYS) {
                        const orig = entryBackup.keys[key];
                        if (!orig)
                            continue;
                        if (orig.existed) {
                            if (currentSettings[key] !== orig.value) {
                                currentSettings[key] = orig.value;
                                modified = true;
                            }
                        }
                        else if (Object.prototype.hasOwnProperty.call(currentSettings, key)) {
                            delete currentSettings[key];
                            modified = true;
                        }
                    }
                }
                else {
                    // Không có file backup (trường hợp đã bị tiêm trước phiên bản này):
                    // Chỉ gỡ các khóa do switch-google tiêm, giữ nguyên mọi cài đặt cá nhân khác
                    const caCert = currentSettings['antigravity.caCertificates'];
                    const extraCert = currentSettings['geminicodeassist.agent.additionalTrustedCertificates'];
                    const hasSwitchGoogleCa = (typeof caCert === 'string' && (caCert === expectedBundle || caCert.includes('switch-google'))) ||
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
            }
            catch (e) {
                errors.push(`${settingsPath}: ${e?.message || 'JSON parse error'}`);
            }
        }
        if (hasBackupFile && errors.length === 0) {
            try {
                fs.unlinkSync(backupFile);
            }
            catch (_) { }
        }
        return {
            restored: errors.length === 0,
            restoredPaths,
            errors
        };
    }
    static isSystemSslCertPemInjected(options) {
        const currentPlatform = options?.platform || process.platform;
        if (currentPlatform !== 'darwin' && currentPlatform !== 'linux')
            return false;
        const targetPath = options?.sysCertPemPath || '/etc/ssl/cert.pem';
        try {
            if (!fs.existsSync(targetPath))
                return false;
            const content = fs.readFileSync(targetPath, 'utf8');
            return content.includes('# BEGIN SWITCH-GOOGLE ROOT CA') || content.includes('# END SWITCH-GOOGLE ROOT CA');
        }
        catch {
            return false;
        }
    }
    static syncSystemSslCertPem(options) {
        const currentPlatform = options?.platform || process.platform;
        if (currentPlatform !== 'darwin' && currentPlatform !== 'linux')
            return false;
        const sysCertPemPath = options?.sysCertPemPath || '/etc/ssl/cert.pem';
        const caPath = options?.caCertPath || this.caCertPath;
        if (!fs.existsSync(sysCertPemPath) || !fs.existsSync(caPath))
            return false;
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
        }
        catch {
            return false;
        }
    }
    static getRemoveSystemSslCertPemCommand(platformOverride) {
        const platform = platformOverride || process.platform;
        if (platform === 'darwin') {
            return `sudo sed -i '' '/# BEGIN SWITCH-GOOGLE ROOT CA/,/# END SWITCH-GOOGLE ROOT CA/d' /etc/ssl/cert.pem`;
        }
        if (platform === 'linux') {
            return `sudo sed -i '/# BEGIN SWITCH-GOOGLE ROOT CA/,/# END SWITCH-GOOGLE ROOT CA/d' /etc/ssl/cert.pem`;
        }
        return '';
    }
    static removeSystemSslCertPem(options) {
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
            const hadBlock = currentSysPem.includes('# BEGIN SWITCH-GOOGLE ROOT CA') ||
                currentSysPem.includes('# END SWITCH-GOOGLE ROOT CA');
            if (!hadBlock) {
                const currentCount = currentSysPem.split('-----BEGIN CERTIFICATE-----').length - 1;
                return { removed: true, hadBlock: false, remainingCerts: currentCount, needsSudo: false, command };
            }
            const cleaned = currentSysPem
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
        }
        catch (err) {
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
    static checkKeychainSyncStatus(platformOverride) {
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
                const sysCerts = execSync(`security find-certificate -a -c "Switch Google Root CA" -p /Library/Keychains/System.keychain 2>/dev/null || true`, { encoding: 'utf8' });
                if (!sysCerts || !sysCerts.includes('BEGIN CERTIFICATE')) {
                    return { synced: false, diskFingerprint, keychainFingerprint: null };
                }
                let matchedFp = null;
                let lastFp = null;
                for (const block of sysCerts.split('-----END CERTIFICATE-----')) {
                    if (!block.includes('-----BEGIN CERTIFICATE-----'))
                        continue;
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
                    }
                    catch {
                        // ignore malformed cert block
                    }
                }
                const keychainFingerprint = matchedFp || lastFp;
                if (!matchedFp) {
                    return { synced: false, diskFingerprint, keychainFingerprint };
                }
                const verified = execSync(`security verify-cert -c "${this.caCertPath}" -p ssl 2>&1 || true`, { encoding: 'utf8' }).includes('...certificate verification successful');
                return {
                    synced: verified,
                    diskFingerprint,
                    keychainFingerprint
                };
            }
            catch {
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
                }
                catch (_) { }
                try {
                    storeOutput += '\n' + execSync('certutil -verifystore "ROOT" "Switch Google Root CA"', {
                        encoding: 'utf8',
                        stdio: ['ignore', 'pipe', 'ignore']
                    });
                }
                catch (_) { }
                const normalizedOut = storeOutput.replace(/[\s:-]/g, '').toUpperCase();
                const matched = (sha1Compact.length > 0 && normalizedOut.includes(sha1Compact)) ||
                    (sha256Compact.length > 0 && normalizedOut.includes(sha256Compact)) ||
                    (serialCompact.length > 4 && normalizedOut.includes(serialCompact));
                return {
                    synced: matched,
                    diskFingerprint,
                    keychainFingerprint: matched ? diskFingerprint : null
                };
            }
            catch {
                return { synced: false, diskFingerprint, keychainFingerprint: null };
            }
        }
        return {
            synced: fs.existsSync(this.caCertPath),
            diskFingerprint: diskFingerprint || 'non-darwin',
            keychainFingerprint: diskFingerprint || 'non-darwin'
        };
    }
    static syncRootCAToKeychain(platformOverride, options) {
        this.ensureRootCA();
        const currentPlatform = platformOverride || process.platform;
        const shouldInjectIde = options?.injectIde === true;
        const combinedBundlePath = this.ensureCombinedCaBundle(currentPlatform);
        if (shouldInjectIde) {
            try {
                this.injectAntigravityIdeSettings();
            }
            catch (_) { }
        }
        let systemCertPemSynced = shouldInjectIde ? this.syncSystemSslCertPem() : false;
        if (currentPlatform === 'darwin') {
            try {
                const { execSync } = require('child_process');
                if (typeof process.getuid === 'function' && process.getuid() === 0) {
                    execSync(`security delete-certificate -c "Switch Google Root CA" /Library/Keychains/System.keychain 2>/dev/null || true`, { stdio: 'ignore' });
                    execSync(`security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "${this.caCertPath}"`, { stdio: 'ignore' });
                    if (shouldInjectIde) {
                        systemCertPemSynced = this.syncSystemSslCertPem();
                    }
                }
                else {
                    // Thêm vào user login keychain không cần quyền root/sudo
                    const loginKeychain = `${process.env.HOME || ''}/Library/Keychains/login.keychain-db`;
                    try {
                        execSync(`security add-trusted-cert -r trustRoot -k "${loginKeychain}" "${this.caCertPath}"`, { stdio: 'ignore' });
                    }
                    catch {
                        execSync(this.getTrustCommand('darwin'), { stdio: 'ignore' });
                    }
                }
            }
            catch (e) {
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
        }
        else if (currentPlatform === 'win32') {
            try {
                const { execSync } = require('child_process');
                try {
                    execSync(`certutil -user -addstore -f "ROOT" "${this.caCertPath}"`, { stdio: 'ignore' });
                }
                catch {
                    execSync(`certutil -addstore -f "ROOT" "${this.caCertPath}"`, { stdio: 'ignore' });
                }
            }
            catch (e) {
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
    static isCertTrusted() {
        return this.checkKeychainSyncStatus().synced;
    }
    static getTrustCommand(platformOverride) {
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
    static getRemoveRootCACommand(platformOverride) {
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
    static removeUserRootCA(platformOverride) {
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
        }
        catch {
            return { attempted: true, removedUserCert: false };
        }
        return { attempted: false, removedUserCert: false };
    }
}
exports.CertManager = CertManager;
