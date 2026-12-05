import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProfileStorage } from '../src/auth/storage';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';
import {
  fetchWithOptionalProxy,
  normalizeProxyUrl,
  formatProxyLabel,
  evictProxyAgent
} from '../src/server/openaiAdapter';
import { findWorkingFreeProxy, normalizeProxyCandidate } from '../src/services/freeProxyPool';

describe('Per-Port Device Fingerprint & Dedicated Proxy Routing', () => {
  let tmpDir: string;
  let storage: ProfileStorage;
  let manager: ProfileManager;
  let rotator: AccountRotator;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-device-profile-'));
    storage = new ProfileStorage(tmpDir);
    manager = new ProfileManager(storage);
    rotator = new AccountRotator(manager);

    const data = storage.load();
    data.profiles['acc-win'] = {
      name: 'acc-win',
      email: 'win@example.com',
      type: 'oauth',
      tokens: {
        access_token: 'mock-access-token',
        refresh_token: 'mock-refresh-token',
        expiry_date: Date.now() + 3600_000
      },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    data.activeProfile = 'acc-win';
    storage.save(data);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists deviceProfile in SQLite and exposes it through listProfiles, getPortStatuses, and getNextAccount', async () => {
    const updated = manager.updateDeviceProfile('acc-win', {
      osType: 'win32',
      arch: 'x64',
      changelist: '997123456',
      userAgent: 'antigravity/cli/1.3.4 (aidev_client; os_type=win32; arch=x64; cl=997123456; auth_method=consumer)',
      proxyUrl: 'http://127.0.0.1:8888'
    });

    expect(updated?.deviceProfile?.osType).toBe('win32');
    expect(updated?.deviceProfile?.arch).toBe('x64');
    expect(updated?.deviceProfile?.proxyUrl).toBe('http://127.0.0.1:8888');

    const listed = manager.listProfiles().find((p) => p.name === 'acc-win');
    expect(listed?.deviceProfile?.osType).toBe('win32');
    expect(listed?.deviceProfile?.proxyUrl).toBe('http://127.0.0.1:8888');

    const port = rotator.getPortStatuses().find((p) => p.profile === 'acc-win');
    expect(port?.deviceProfile?.changelist).toBe('997123456');
    expect(port?.deviceProfile?.proxyUrl).toBe('http://127.0.0.1:8888');

    const creds = await rotator.getNextAccount();
    expect(creds.deviceProfile?.osType).toBe('win32');
    expect(creds.deviceProfile?.arch).toBe('x64');
    expect(creds.deviceProfile?.proxyUrl).toBe('http://127.0.0.1:8888');
  });

  it('clears empty proxyUrl and invalidates tokenCache on updateDeviceProfile', async () => {
    await manager.getTokenForProfile('acc-win'); // làm nóng tokenCache
    manager.updateDeviceProfile('acc-win', {
      osType: 'linux',
      arch: 'x64',
      proxyUrl: 'http://127.0.0.1:9999'
    });
    const tok1 = await manager.getTokenForProfile('acc-win');
    expect(tok1.deviceProfile?.osType).toBe('linux');
    expect(tok1.deviceProfile?.proxyUrl).toBe('http://127.0.0.1:9999');

    manager.updateDeviceProfile('acc-win', { proxyUrl: '   ' });
    const tok2 = await manager.getTokenForProfile('acc-win');
    expect(tok2.deviceProfile?.osType).toBe('linux');
    expect(tok2.deviceProfile?.proxyUrl).toBeUndefined();
  });

  it('routes HTTP requests through ProxyAgent via undici fetch when proxyUrl is provided', async () => {
    let seenUrl = '';
    const proxyServer = http.createServer((req, res) => {
      seenUrl = req.url || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ proxied: true, target: req.url }));
    });

    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const addr = proxyServer.address() as any;
    const proxyUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const resp = await fetchWithOptionalProxy('http://upstream.local.test/v1/check', { method: 'GET' }, proxyUrl);
      expect(resp.ok).toBe(true);
      const body = await resp.json();
      expect(body.proxied).toBe(true);
      expect(seenUrl).toBe('http://upstream.local.test/v1/check');
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }
  });

  it('auto-assigns unique device fingerprint and non-duplicate working free proxy for new ports', async () => {
    // Port 1 đã dùng proxy A
    manager.updateDeviceProfile('acc-win', { proxyUrl: 'http://10.0.0.1:8080' });

    // Thêm port mới acc-mac
    const data = storage.load();
    data.profiles['acc-mac'] = {
      name: 'acc-mac',
      email: 'mac@example.com',
      type: 'oauth',
      tokens: { access_token: 'tok2', expiry_date: Date.now() + 3600_000 },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    storage.save(data);

    const probed: string[] = [];
    const enriched = await manager.ensureAutoDeviceAndFreeProxy('acc-mac', {
      candidatesOverride: ['http://10.0.0.1:8080', 'http://10.0.0.2:3128', 'http://10.0.0.3:8080'],
      probeFn: async (proxyUrl) => {
        probed.push(proxyUrl);
        if (proxyUrl === 'http://10.0.0.2:3128') {
          return { proxyUrl, publicIp: '10.0.0.2', latencyMs: 120 };
        }
        return null;
      }
    });

    // Phải bỏ qua proxy trùng của acc-win và gán proxy sống tiếp theo khi truyền candidatesOverride
    expect(probed).not.toContain('http://10.0.0.1:8080');
    expect(enriched?.deviceProfile?.proxyUrl).toBe('http://10.0.0.2:3128');
    expect(['darwin', 'linux', 'win32']).toContain(enriched?.deviceProfile?.osType);
    expect(['arm64', 'x64']).toContain(enriched?.deviceProfile?.arch);
    expect(enriched?.deviceProfile?.userAgent).toContain('antigravity/cli/');
  });

  it('does NOT auto-assign free public proxies by default to protect Google accounts from bans', async () => {
    const data = storage.load();
    data.profiles['acc-safe'] = {
      name: 'acc-safe',
      email: 'safe@example.com',
      type: 'oauth',
      tokens: { access_token: 'tok-safe', expiry_date: Date.now() + 3600_000 },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    storage.save(data);

    const enriched = await manager.ensureAutoDeviceAndFreeProxy('acc-safe');
    expect(enriched?.deviceProfile?.proxyUrl).toBeUndefined();
    expect(['darwin', 'linux', 'win32']).toContain(enriched?.deviceProfile?.osType);
    expect(['arm64', 'x64']).toContain(enriched?.deviceProfile?.arch);
  });

  it('normalizes proxy candidate lines and picks lowest-latency working proxy', async () => {
    expect(normalizeProxyCandidate(' 1.2.3.4:8080 ')).toBe('http://1.2.3.4:8080');
    expect(normalizeProxyCandidate('socks5://1.2.3.4:1080')).toBeNull();

    const best = await findWorkingFreeProxy({
      candidatesOverride: ['http://1.1.1.1:80', 'http://2.2.2.2:80', 'http://3.3.3.3:80'],
      batchSize: 3,
      probeFn: async (proxyUrl) => {
        if (proxyUrl === 'http://1.1.1.1:80') return null;
        if (proxyUrl === 'http://2.2.2.2:80') return { proxyUrl, latencyMs: 500 };
        return { proxyUrl, latencyMs: 90 };
      }
    });
    expect(best?.proxyUrl).toBe('http://3.3.3.3:80');
  });

  it('normalizes common proxy input formats and rejects unsupported schemes', () => {
    expect(normalizeProxyUrl('')).toEqual({ normalized: undefined });
    expect(normalizeProxyUrl('103.237.102.191:11111')).toEqual({
      normalized: 'http://103.237.102.191:11111'
    });
    expect(normalizeProxyUrl('user:pass@10.0.0.1:8080')).toEqual({
      normalized: 'http://user:pass@10.0.0.1:8080'
    });
    expect(normalizeProxyUrl('45.155.226.177:3128:myuser:p@ss#1:extra')).toEqual({
      normalized: 'http://myuser:p%40ss%231%3Aextra@45.155.226.177:3128'
    });
    expect(normalizeProxyUrl('http://myuser:p@ss#1@45.155.226.177:3128/')).toEqual({
      normalized: 'http://myuser:p%40ss%231@45.155.226.177:3128'
    });
    expect(normalizeProxyUrl('https://proxy.example.com:8443/')).toEqual({
      normalized: 'https://proxy.example.com:8443'
    });

    const socksResult = normalizeProxyUrl('socks5://127.0.0.1:1080');
    expect(socksResult.error).toContain('socks5://');
    expect(socksResult.normalized).toBeUndefined();

    expect(formatProxyLabel('http://secretUser:secretPass@45.155.226.177:3128')).toBe('45.155.226.177:3128');
  });

  it('retries once with a fresh ProxyAgent when a proxy drops a stale socket and masks credentials on failure', async () => {
    let attempts = 0;
    const flakyProxy = http.createServer((req, res) => {
      attempts += 1;
      if (attempts === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ recovered: true, attempts }));
    });

    await new Promise<void>((resolve) => flakyProxy.listen(0, '127.0.0.1', resolve));
    const addr = flakyProxy.address() as any;
    const proxyUrl = `http://alice:superSecret@127.0.0.1:${addr.port}`;

    try {
      const resp = await fetchWithOptionalProxy('http://upstream.local.test/retry', { method: 'GET' }, proxyUrl);
      expect(resp.ok).toBe(true);
      const body = await resp.json();
      expect(body.recovered).toBe(true);
      expect(attempts).toBe(2);
    } finally {
      evictProxyAgent(proxyUrl);
      await new Promise<void>((resolve) => flakyProxy.close(() => resolve()));
    }

    await expect(
      fetchWithOptionalProxy('http://upstream.local.test/fail', { method: 'GET' }, proxyUrl)
    ).rejects.toThrow(new RegExp(`Proxy \\[127\\.0\\.0\\.1:${addr.port}\\] lỗi kết nối`));

    try {
      await fetchWithOptionalProxy('http://upstream.local.test/fail', { method: 'GET' }, proxyUrl);
    } catch (err: any) {
      expect(err.message).not.toContain('superSecret');
      expect(err.isProxyError).toBe(true);
    }
  });
});
