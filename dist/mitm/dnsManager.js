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
exports.DnsManager = void 0;
const fs = __importStar(require("fs"));
const HOSTS_FILE = process.platform === 'win32'
    ? `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\drivers\\etc\\hosts`
    : '/etc/hosts';
const START_MARKER = '# BEGIN SWITCH-GOOGLE MITM';
const END_MARKER = '# END SWITCH-GOOGLE MITM';
const TARGET_DOMAINS = [
    'daily-cloudcode-pa.googleapis.com',
    'cloudcode-pa.googleapis.com'
];
class DnsManager {
    static getHostsFilePath(hostsFileOverride) {
        return hostsFileOverride || HOSTS_FILE;
    }
    static hasValidHostEntries(content) {
        if (!content)
            return false;
        return TARGET_DOMAINS.every((domain) => {
            const escaped = domain.replace(/\./g, '\\.');
            const regex = new RegExp(`^\\s*127\\.0\\.0\\.1\\s+${escaped}(?:\\s|#|$)`, 'm');
            return regex.test(content);
        });
    }
    static hasIpv6HostEntries(content) {
        if (!content)
            return false;
        return TARGET_DOMAINS.every((domain) => {
            const escaped = domain.replace(/\./g, '\\.');
            const regex = new RegExp(`^\\s*::1\\s+${escaped}(?:\\s|#|$)`, 'm');
            return regex.test(content);
        });
    }
    static isIpv6Enabled(hostsFileOverride) {
        try {
            const targetFile = this.getHostsFilePath(hostsFileOverride);
            if (!fs.existsSync(targetFile))
                return false;
            const content = fs.readFileSync(targetFile, 'utf8');
            return this.hasIpv6HostEntries(content);
        }
        catch {
            return false;
        }
    }
    static hasAnyRedirectInContent(content) {
        if (!content)
            return false;
        if (content.includes(START_MARKER) || content.includes(END_MARKER)) {
            return true;
        }
        return TARGET_DOMAINS.some((domain) => {
            const escaped = domain.replace(/\./g, '\\.');
            const regex = new RegExp(`^\\s*(?:127\\.0\\.0\\.1|::1)\\s+${escaped}(?:\\s|#|$)`, 'm');
            return regex.test(content);
        });
    }
    static hasAnyRedirect(hostsFileOverride) {
        try {
            const targetFile = this.getHostsFilePath(hostsFileOverride);
            if (!fs.existsSync(targetFile))
                return false;
            const content = fs.readFileSync(targetFile, 'utf8');
            return this.hasAnyRedirectInContent(content);
        }
        catch {
            return false;
        }
    }
    static isEnabled(hostsFileOverride) {
        try {
            const targetFile = this.getHostsFilePath(hostsFileOverride);
            if (!fs.existsSync(targetFile))
                return false;
            const content = fs.readFileSync(targetFile, 'utf8');
            return this.hasValidHostEntries(content);
        }
        catch {
            return false;
        }
    }
    static stripRedirectEntries(content) {
        if (!content)
            return content;
        let cleaned = content.replace(new RegExp(`(?:\\r?\\n)*${START_MARKER}[\\s\\S]*?${END_MARKER}\\r?\\n?`, 'g'), '\n');
        for (const domain of TARGET_DOMAINS) {
            const escaped = domain.replace(/\./g, '\\.');
            cleaned = cleaned.replace(new RegExp(`^\\s*(?:127\\.0\\.0\\.1|::1)\\s+${escaped}(?:\\s.*)?\\r?\\n?`, 'gm'), '');
        }
        cleaned = cleaned.replace(new RegExp(`^\\s*${START_MARKER}\\s*\\r?\\n?`, 'gm'), '');
        cleaned = cleaned.replace(new RegExp(`^\\s*${END_MARKER}\\s*\\r?\\n?`, 'gm'), '');
        return cleaned.replace(/\n{3,}/g, '\n\n');
    }
    static disable(options) {
        const targetFile = this.getHostsFilePath(options?.hostsFile);
        const platform = options?.platform || process.platform;
        const command = this.getDisableCommand(platform);
        try {
            if (!fs.existsSync(targetFile)) {
                return { removed: true, hadEntries: false, needsSudo: false, command };
            }
            const content = fs.readFileSync(targetFile, 'utf8');
            const hadEntries = this.hasAnyRedirectInContent(content);
            if (!hadEntries) {
                return { removed: true, hadEntries: false, needsSudo: false, command };
            }
            const cleaned = this.stripRedirectEntries(content);
            fs.writeFileSync(targetFile, cleaned, 'utf8');
            return { removed: true, hadEntries: true, needsSudo: false, command };
        }
        catch (err) {
            const code = err?.code || '';
            const needsSudo = code === 'EACCES' || code === 'EPERM';
            return {
                removed: false,
                hadEntries: true,
                needsSudo,
                command,
                error: err?.message || 'Không thể ghi vào tệp hosts'
            };
        }
    }
    static getWindowsEnableScript(hostsFile = 'C:\\Windows\\System32\\drivers\\etc\\hosts') {
        const entries = [
            START_MARKER,
            ...TARGET_DOMAINS.flatMap((d) => [`127.0.0.1 ${d}`, `::1 ${d}`]),
            END_MARKER
        ].map((line) => `'${line}'`).join(', ');
        return `$h = '${hostsFile}'; $c = Get-Content -Path $h -Raw -ErrorAction SilentlyContinue; if ($null -eq $c) { $c = '' }; $c = [regex]::Replace($c, '(?s)${START_MARKER}.*?${END_MARKER}\\r?\\n?', '').TrimEnd(); $b = @(${entries}) -join [Environment]::NewLine; Set-Content -Path $h -Value ($c + [Environment]::NewLine + $b + [Environment]::NewLine) -Encoding ASCII; ipconfig /flushdns`;
    }
    static getEnableCommand(platformOverride) {
        const platform = platformOverride || process.platform;
        if (platform === 'win32') {
            const winHosts = process.platform === 'win32' ? HOSTS_FILE : 'C:\\Windows\\System32\\drivers\\etc\\hosts';
            return `powershell -NoProfile -Command "${this.getWindowsEnableScript(winHosts)}"`;
        }
        const lines = [
            START_MARKER,
            ...TARGET_DOMAINS.flatMap((d) => [`127.0.0.1 ${d}`, `::1 ${d}`]),
            END_MARKER
        ].join('\\n');
        const cleanCmd = platform === 'darwin'
            ? `sudo sed -i '' '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE} 2>/dev/null || true`
            : `sudo sed -i '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE} 2>/dev/null || true`;
        const appendCmd = `printf '\\n${lines}\\n' | sudo tee -a ${HOSTS_FILE} > /dev/null`;
        if (platform === 'darwin') {
            return `(${cleanCmd}) && ${appendCmd} && (dscacheutil -flushcache 2>/dev/null || true) && (sudo killall -HUP mDNSResponder 2>/dev/null || true)`;
        }
        return `(${cleanCmd}) && ${appendCmd}`;
    }
    static getWindowsDisableScript(hostsFile = 'C:\\Windows\\System32\\drivers\\etc\\hosts') {
        const domainPattern = TARGET_DOMAINS.map((d) => d.replace(/\./g, '\\.')).join('|');
        return `$h = '${hostsFile}'; $c = Get-Content -Path $h -Raw -ErrorAction SilentlyContinue; if ($c) { $c = [regex]::Replace($c, '(?s)${START_MARKER}.*?${END_MARKER}\\r?\\n?', ''); $c = [regex]::Replace($c, '(?m)^\\s*(?:127\\.0\\.0\\.1|::1)\\s+(?:${domainPattern})(?:\\s.*)?\\r?\\n?', ''); $c = [regex]::Replace($c, '(\\r?\\n){3,}', [Environment]::NewLine + [Environment]::NewLine); Set-Content -Path $h -Value $c -Encoding ASCII }; ipconfig /flushdns`;
    }
    static getDisableCommand(platformOverride) {
        const platform = platformOverride || process.platform;
        if (platform === 'win32') {
            const winHosts = process.platform === 'win32' ? HOSTS_FILE : 'C:\\Windows\\System32\\drivers\\etc\\hosts';
            return `powershell -NoProfile -Command "${this.getWindowsDisableScript(winHosts)}"`;
        }
        if (platform === 'darwin') {
            return `(sudo sed -i '' '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE} 2>/dev/null || true) && (sudo sed -i '' -E '/^[[:space:]]*(127\\.0\\.0\\.1|::1)[[:space:]]+(daily-)?cloudcode-pa\\.googleapis\\.com([[:space:]]|#|$)/d' ${HOSTS_FILE} 2>/dev/null || true) && (dscacheutil -flushcache 2>/dev/null || true) && (sudo killall -HUP mDNSResponder 2>/dev/null || true)`;
        }
        return `(sudo sed -i '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE} 2>/dev/null || true) && (sudo sed -i -E '/^[[:space:]]*(127\\.0\\.0\\.1|::1)[[:space:]]+(daily-)?cloudcode-pa\\.googleapis\\.com([[:space:]]|#|$)/d' ${HOSTS_FILE} 2>/dev/null || true)`;
    }
    static registerExitRollback() {
        const rollback = () => {
            try {
                if (DnsManager.hasAnyRedirect()) {
                    DnsManager.disable();
                }
            }
            catch { }
        };
        process.once('SIGINT', () => { rollback(); process.exit(0); });
        process.once('SIGTERM', () => { rollback(); process.exit(0); });
        process.once('beforeExit', () => { rollback(); });
    }
}
exports.DnsManager = DnsManager;
