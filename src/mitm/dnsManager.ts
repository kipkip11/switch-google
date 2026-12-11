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
  public static getHostsFilePath(hostsFileOverride?: string): string {
    return hostsFileOverride || HOSTS_FILE;
  }

  public static hasValidHostEntries(content: string): boolean {
    if (!content) return false;
    return TARGET_DOMAINS.every((domain) => {
      const escaped = domain.replace(/\./g, '\\.');
      const regex = new RegExp(`^\\s*127\\.0\\.0\\.1\\s+${escaped}(?:\\s|#|$)`, 'm');
      return regex.test(content);
    });
  }

  public static hasIpv6HostEntries(content: string): boolean {
    if (!content) return false;
    return TARGET_DOMAINS.every((domain) => {
      const escaped = domain.replace(/\./g, '\\.');
      const regex = new RegExp(`^\\s*::1\\s+${escaped}(?:\\s|#|$)`, 'm');
      return regex.test(content);
    });
  }

  public static isIpv6Enabled(hostsFileOverride?: string): boolean {
    try {
      const targetFile = this.getHostsFilePath(hostsFileOverride);
      if (!fs.existsSync(targetFile)) return false;
      const content = fs.readFileSync(targetFile, 'utf8');
      return this.hasIpv6HostEntries(content);
    } catch {
      return false;
    }
  }

  public static hasAnyRedirectInContent(content: string): boolean {
    if (!content) return false;
    if (content.includes(START_MARKER) || content.includes(END_MARKER)) {
      return true;
    }
    return TARGET_DOMAINS.some((domain) => {
      const escaped = domain.replace(/\./g, '\\.');
      const regex = new RegExp(`^\\s*(?:127\\.0\\.0\\.1|::1)\\s+${escaped}(?:\\s|#|$)`, 'm');
      return regex.test(content);
    });
  }

  public static hasAnyRedirect(hostsFileOverride?: string): boolean {
    try {
      const targetFile = this.getHostsFilePath(hostsFileOverride);
      if (!fs.existsSync(targetFile)) return false;
      const content = fs.readFileSync(targetFile, 'utf8');
      return this.hasAnyRedirectInContent(content);
    } catch {
      return false;
    }
  }

  public static isEnabled(hostsFileOverride?: string): boolean {
    try {
      const targetFile = this.getHostsFilePath(hostsFileOverride);
      if (!fs.existsSync(targetFile)) return false;
      const content = fs.readFileSync(targetFile, 'utf8');
      return this.hasValidHostEntries(content);
    } catch {
      return false;
    }
  }

  public static stripRedirectEntries(content: string): string {
    if (!content) return content;
    let cleaned = content.replace(
      new RegExp(`(?:\\r?\\n)*${START_MARKER}[\\s\\S]*?${END_MARKER}\\r?\\n?`, 'g'),
      '\n'
    );
    for (const domain of TARGET_DOMAINS) {
      const escaped = domain.replace(/\./g, '\\.');
      cleaned = cleaned.replace(
        new RegExp(`^\\s*(?:127\\.0\\.0\\.1|::1)\\s+${escaped}(?:\\s.*)?\\r?\\n?`, 'gm'),
        ''
      );
    }
    cleaned = cleaned.replace(new RegExp(`^\\s*${START_MARKER}\\s*\\r?\\n?`, 'gm'), '');
    cleaned = cleaned.replace(new RegExp(`^\\s*${END_MARKER}\\s*\\r?\\n?`, 'gm'), '');
    return cleaned.replace(/\n{3,}/g, '\n\n');
  }

  public static disable(options?: {
    hostsFile?: string;
    platform?: string;
  }): {
    removed: boolean;
    hadEntries: boolean;
    needsSudo: boolean;
    command: string;
    error?: string;
  } {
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
    } catch (err: any) {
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

  public static getWindowsEnableScript(hostsFile = 'C:\\Windows\\System32\\drivers\\etc\\hosts'): string {
    const entries = [
      START_MARKER,
      ...TARGET_DOMAINS.flatMap((d) => [`127.0.0.1 ${d}`, `::1 ${d}`]),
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
      ...TARGET_DOMAINS.flatMap((d) => [`127.0.0.1 ${d}`, `::1 ${d}`]),
      END_MARKER
    ].join('\\n');
    const cleanCmd =
      platform === 'darwin'
        ? `sudo sed -i '' '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE} 2>/dev/null || true`
        : `sudo sed -i '/${START_MARKER}/,/${END_MARKER}/d' ${HOSTS_FILE} 2>/dev/null || true`;
    const appendCmd = `printf '\\n${lines}\\n' | sudo tee -a ${HOSTS_FILE} > /dev/null`;
    if (platform === 'darwin') {
      return `(${cleanCmd}) && ${appendCmd} && (dscacheutil -flushcache 2>/dev/null || true) && (sudo killall -HUP mDNSResponder 2>/dev/null || true)`;
    }
    return `(${cleanCmd}) && ${appendCmd}`;
  }

  public static getWindowsDisableScript(hostsFile = 'C:\\Windows\\System32\\drivers\\etc\\hosts'): string {
    const domainPattern = TARGET_DOMAINS.map((d) => d.replace(/\./g, '\\.')).join('|');
    return `$h = '${hostsFile}'; $c = Get-Content -Path $h -Raw -ErrorAction SilentlyContinue; if ($c) { $c = [regex]::Replace($c, '(?s)${START_MARKER}.*?${END_MARKER}\\r?\\n?', ''); $c = [regex]::Replace($c, '(?m)^\\s*(?:127\\.0\\.0\\.1|::1)\\s+(?:${domainPattern})(?:\\s.*)?\\r?\\n?', ''); $c = [regex]::Replace($c, '(\\r?\\n){3,}', [Environment]::NewLine + [Environment]::NewLine); Set-Content -Path $h -Value $c -Encoding ASCII }; ipconfig /flushdns`;
  }

  public static getDisableCommand(platformOverride?: string): string {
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

  public static registerExitRollback(): void {
    const rollback = () => {
      try {
        if (DnsManager.hasAnyRedirect()) {
          DnsManager.disable();
        }
      } catch {}
    };

    process.once('SIGINT', () => { rollback(); process.exit(0); });
    process.once('SIGTERM', () => { rollback(); process.exit(0); });
    process.once('beforeExit', () => { rollback(); });
  }
}
