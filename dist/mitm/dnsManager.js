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
    static hasValidHostEntries(content) {
        if (!content)
            return false;
        return TARGET_DOMAINS.every((domain) => {
            const escaped = domain.replace(/\./g, '\\.');
            const regex = new RegExp(`^\\s*127\\.0\\.0\\.1\\s+${escaped}(?:\\s|#|$)`, 'm');
            return regex.test(content);
        });
    }
    static isEnabled() {
        try {
            if (!fs.existsSync(HOSTS_FILE))
                return false;
            const content = fs.readFileSync(HOSTS_FILE, 'utf8');
            return this.hasValidHostEntries(content);
        }
        catch {
            return false;
        }
    }
    static getWindowsEnableScript(hostsFile = 'C:\\Windows\\System32\\drivers\\etc\\hosts') {
        const entries = [
            START_MARKER,
            ...TARGET_DOMAINS.map((d) => `127.0.0.1 ${d}`),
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
            ...TARGET_DOMAINS.map((d) => `127.0.0.1 ${d}`),
            END_MARKER
        ].join('\\n');
        return `echo "${lines}" | sudo tee -a ${HOSTS_FILE} > /dev/null`;
    }
    static getDisableCommand(platformOverride) {
        const platform = platformOverride || process.platform;
        if (platform === 'win32') {
            const winHosts = process.platform === 'win32' ? HOSTS_FILE : 'C:\\Windows\\System32\\drivers\\etc\\hosts';
            return `powershell -NoProfile -Command "$h = '${winHosts}'; $c = Get-Content -Path $h -Raw -ErrorAction SilentlyContinue; if ($c) { $c = [regex]::Replace($c, '(?s)${START_MARKER}.*?${END_MARKER}\\r?\\n?', ''); Set-Content -Path $h -Value $c -Encoding ASCII }; ipconfig /flushdns"`;
        }
        return `sudo sed -i '' '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE} 2>/dev/null || sudo sed -i '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE}`;
    }
    static registerExitRollback() {
        const rollback = () => {
            try {
                if (DnsManager.isEnabled()) {
                    // Chỉ cố gắng gỡ nếu có quyền write hoặc chạy ngầm an toàn
                    const content = fs.readFileSync(HOSTS_FILE, 'utf8');
                    const reg = new RegExp(`${START_MARKER}[\\s\\S]*?${END_MARKER}\\n?`, 'g');
                    const clean = content.replace(reg, '');
                    fs.writeFileSync(HOSTS_FILE, clean, 'utf8');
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
