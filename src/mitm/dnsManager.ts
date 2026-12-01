import * as fs from 'fs';
import { execSync } from 'child_process';

const HOSTS_FILE = process.platform === 'win32'
  ? `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\drivers\\etc\\hosts`
  : '/etc/hosts';

const START_MARKER = '# BEGIN SWITCH-GOOGLE MITM';
const END_MARKER = '# END SWITCH-GOOGLE MITM';

const TARGET_DOMAINS = [
  'daily-cloudcode-pa.googleapis.com',
  'cloudcode-pa.googleapis.com'
];

export class DnsManager {
  public static hasValidHostEntries(content: string): boolean {
    if (!content) return false;
    return TARGET_DOMAINS.every((domain) => {
      const escaped = domain.replace(/\./g, '\\.');
      const regex = new RegExp(`^\\s*127\\.0\\.0\\.1\\s+${escaped}(?:\\s|#|$)`, 'm');
      return regex.test(content);
    });
  }

  public static isEnabled(): boolean {
    try {
      if (!fs.existsSync(HOSTS_FILE)) return false;
      const content = fs.readFileSync(HOSTS_FILE, 'utf8');
      return this.hasValidHostEntries(content);
    } catch {
      return false;
    }
  }

  public static getWindowsEnableScript(hostsFile = 'C:\\Windows\\System32\\drivers\\etc\\hosts'): string {
    const entries = [
      START_MARKER,
      ...TARGET_DOMAINS.map((d) => `127.0.0.1 ${d}`),
      END_MARKER
    ].map((line) => `'${line}'`).join(', ');
    return `$h = '${hostsFile}'; $c = Get-Content -Path $h -Raw -ErrorAction SilentlyContinue; if ($null -eq $c) { $c = '' }; $c = [regex]::Replace($c, '(?s)${START_MARKER}.*?${END_MARKER}\\r?\\n?', '').TrimEnd(); $b = @(${entries}) -join [Environment]::NewLine; Set-Content -Path $h -Value ($c + [Environment]::NewLine + $b + [Environment]::NewLine) -Encoding ASCII; ipconfig /flushdns`;
  }

  public static getEnableCommand(platformOverride?: string): string {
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

  public static getDisableCommand(platformOverride?: string): string {
    const platform = platformOverride || process.platform;
    if (platform === 'win32') {
      const winHosts = process.platform === 'win32' ? HOSTS_FILE : 'C:\\Windows\\System32\\drivers\\etc\\hosts';
      return `powershell -NoProfile -Command "$h = '${winHosts}'; $c = Get-Content -Path $h -Raw -ErrorAction SilentlyContinue; if ($c) { $c = [regex]::Replace($c, '(?s)${START_MARKER}.*?${END_MARKER}\\r?\\n?', ''); Set-Content -Path $h -Value $c -Encoding ASCII }; ipconfig /flushdns"`;
    }
    return `sudo sed -i '' '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE} 2>/dev/null || sudo sed -i '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE}`;
  }

  public static registerExitRollback(): void {
    const rollback = () => {
      try {
        if (DnsManager.isEnabled()) {
          // Chỉ cố gắng gỡ nếu có quyền write hoặc chạy ngầm an toàn
          const content = fs.readFileSync(HOSTS_FILE, 'utf8');
          const reg = new RegExp(`${START_MARKER}[\\s\\S]*?${END_MARKER}\\n?`, 'g');
          const clean = content.replace(reg, '');
          fs.writeFileSync(HOSTS_FILE, clean, 'utf8');
        }
      } catch {}
    };

    process.once('SIGINT', () => { rollback(); process.exit(0); });
    process.once('SIGTERM', () => { rollback(); process.exit(0); });
    process.once('beforeExit', () => { rollback(); });
  }
}
