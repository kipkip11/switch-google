import http from 'http';
import https from 'https';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export interface ProxyCandidate {
  type: 'http' | 'socks5';
  host: string;
  port: number;
  source: string;
  latencyMs?: number;
  isWorking?: boolean;
}

export class ProxyDetector {
  private static readonly COMMON_PORTS = [
    { port: 7890, type: 'http' as const, name: 'Clash / Mihomo' },
    { port: 7897, type: 'http' as const, name: 'Clash Verge Rev' },
    { port: 10808, type: 'http' as const, name: 'v2rayN / v2rayA HTTP' },
    { port: 10809, type: 'http' as const, name: 'v2rayN SOCKS / HTTP' },
    { port: 20171, type: 'http' as const, name: 'Sing-box' },
    { port: 6152, type: 'http' as const, name: 'Surge' },
    { port: 1087, type: 'http' as const, name: 'ShadowsocksX' }
  ];

  /**
   * Đọc cấu hình HTTP/HTTPS proxy từ macOS networksetup hoặc scutil
   */
  public static async getSystemProxy(): Promise<ProxyCandidate | null> {
    if (process.platform !== 'darwin') return null;
    try {
      const { stdout } = await execAsync('scutil --proxy');
      const enabledMatch = stdout.match(/HTTPEnable\s*:\s*1/);
      const hostMatch = stdout.match(/HTTPProxy\s*:\s*([^\s]+)/);
      const portMatch = stdout.match(/HTTPPort\s*:\s*(\d+)/);

      if (enabledMatch && hostMatch && portMatch) {
        return {
          type: 'http',
          host: hostMatch[1],
          port: parseInt(portMatch[1], 10),
          source: 'macOS System Proxy'
        };
      }
    } catch (_) {}
    return null;
  }

  /**
   * Kiểm tra xem một port cục bộ có đang lắng nghe và kết nối được không
   */
  public static checkPortOpen(port: number, host = '127.0.0.1', timeoutMs = 400): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = new (require('net').Socket)();
      let hasResolved = false;

      socket.setTimeout(timeoutMs);
      socket.once('connect', () => {
        hasResolved = true;
        socket.destroy();
        resolve(true);
      });
      socket.once('timeout', () => {
        if (!hasResolved) {
          hasResolved = true;
          socket.destroy();
          resolve(false);
        }
      });
      socket.once('error', () => {
        if (!hasResolved) {
          hasResolved = true;
          socket.destroy();
          resolve(false);
        }
      });
      socket.connect(port, host);
    });
  }

  /**
   * Quét toàn bộ các cổng proxy cục bộ phổ biến và trả về danh sách khả dụng
   */
  public static async scanLocalProxies(): Promise<ProxyCandidate[]> {
    const candidates: ProxyCandidate[] = [];

    // 1. Kiểm tra proxy hệ thống macOS
    const sysProxy = await this.getSystemProxy();
    if (sysProxy) {
      candidates.push(sysProxy);
    }

    // 2. Quét nhanh các cổng phổ biến
    const checks = this.COMMON_PORTS.map(async (item) => {
      const isOpen = await this.checkPortOpen(item.port);
      if (isOpen) {
        return {
          type: item.type,
          host: '127.0.0.1',
          port: item.port,
          source: item.name
        } as ProxyCandidate;
      }
      return null;
    });

    const results = await Promise.all(checks);
    for (const r of results) {
      if (r && !candidates.some((c) => c.port === r.port && c.host === r.host)) {
        candidates.push(r);
      }
    }

    return candidates;
  }

  /**
   * Kiểm tra độ trễ và tính khả dụng của proxy tới endpoint Google CloudCode
   */
  public static async testProxyLatency(proxy: ProxyCandidate, timeoutMs = 2500): Promise<{ isWorking: boolean; latencyMs: number }> {
    const start = Date.now();
    return new Promise((resolve) => {
      const req = http.request(
        {
          host: proxy.host,
          port: proxy.port,
          method: 'CONNECT',
          path: 'daily-cloudcode-pa.googleapis.com:443',
          timeout: timeoutMs
        },
        () => {
          resolve({ isWorking: true, latencyMs: Date.now() - start });
        }
      );

      req.on('timeout', () => {
        req.destroy();
        resolve({ isWorking: false, latencyMs: timeoutMs });
      });

      req.on('error', () => {
        resolve({ isWorking: false, latencyMs: -1 });
      });

      req.end();
    });
  }
}
