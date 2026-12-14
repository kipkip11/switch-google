import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProfileStorage } from '../src/auth/storage';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';
import { createOpenAiRouter } from '../src/server/openaiAdapter';
import { HubSecurityManager } from '../src/services/hubSecurity';
import { ClientModeManager } from '../src/services/clientMode';
import { createAdminAuthMiddleware, registerHubRoutes } from '../src/server/hubRoutes';

async function httpReq(
  server: http.Server,
  method: string,
  reqPath: string,
  options?: { headers?: Record<string, string>; body?: any }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: any }> {
  const addr = server.address() as any;
  const payload = options?.body !== undefined ? JSON.stringify(options.body) : undefined;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path: reqPath,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(options?.headers || {})
        }
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          let parsed: any = null;
          try {
            parsed = JSON.parse(data);
          } catch {}
          resolve({ status: res.statusCode || 0, headers: res.headers, text: data, json: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Server/Client Hub, Admin Auth, Strict /v1 Key & Token Broker', () => {
  let tmpDir: string;
  let storage: ProfileStorage;
  let manager: ProfileManager;
  let rotator: AccountRotator;
  let security: HubSecurityManager;
  let server: http.Server;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-hub-test-'));
    storage = new ProfileStorage(tmpDir);
    manager = new ProfileManager(storage);
    rotator = new AccountRotator(manager);
    security = new HubSecurityManager();

    const app = express();
    app.use(express.json());
    app.use(createAdminAuthMiddleware(manager, security));
    registerHubRoutes(app, manager, rotator, security);
    app.get('/api/secret-admin-probe', (_req, res) => res.json({ ok: true }));
    app.use('/v1', createOpenAiRouter(manager, rotator, 1909));

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      storage.getSqlite().close();
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('1. Admin Auth chặn truy cập từ tên miền ngoài (Cloudflare/X-Forwarded-For) và cho phép sau khi đăng nhập', async () => {
    const sqlite = storage.getSqlite();
    security.setAdminPassword(sqlite, 'super-secret-123', true);

    // Giả lập truy cập từ https://toke.hoangquoc.click qua Cloudflare (có CF-Connecting-IP)
    const blocked = await httpReq(server, 'GET', '/api/secret-admin-probe', {
      headers: { 'cf-connecting-ip': '203.0.113.10' }
    });
    expect(blocked.status).toBe(401);
    expect(blocked.json?.code).toBe('admin_auth_required');

    // Sai mật khẩu -> 401
    const badLogin = await httpReq(server, 'POST', '/api/auth/login', {
      headers: { 'cf-connecting-ip': '203.0.113.10' },
      body: { password: 'wrong-password' }
    });
    expect(badLogin.status).toBe(401);

    // Đúng mật khẩu -> 200 + Set-Cookie session
    const okLogin = await httpReq(server, 'POST', '/api/auth/login', {
      headers: { 'cf-connecting-ip': '203.0.113.10' },
      body: { password: 'super-secret-123' }
    });
    expect(okLogin.status).toBe(200);
    expect(okLogin.json?.token).toBeTruthy();

    const allowed = await httpReq(server, 'GET', '/api/secret-admin-probe', {
      headers: {
        'cf-connecting-ip': '203.0.113.10',
        'x-admin-token': okLogin.json.token
      }
    });
    expect(allowed.status).toBe(200);
    expect(allowed.json?.ok).toBe(true);
  });

  test('2. /v1/* chặn key giả sk-fake (vá lỗ hổng startsWith sk-) và chỉ nhận đúng Virtual API Key trong DB', async () => {
    manager.createApiKey('Client-A');

    // Key giả bắt đầu bằng sk- từ bên ngoài -> phải bị từ chối 401
    const fakeRes = await httpReq(server, 'POST', '/v1/chat/completions', {
      headers: {
        'cf-connecting-ip': '203.0.113.20',
        Authorization: 'Bearer sk-fake-hacker-key'
      },
      body: { model: 'gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }] }
    });
    expect(fakeRes.status).toBe(401);
    expect(fakeRes.json?.error?.code).toBe('invalid_api_key');

    // Key sk-switch-local qua Cloudflare (không phải loopback thật) -> cũng phải bị chặn 401
    const spoofLocal = await httpReq(server, 'POST', '/v1/chat/completions', {
      headers: {
        'x-forwarded-for': '203.0.113.20',
        Authorization: 'Bearer sk-switch-local'
      },
      body: { model: 'gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }] }
    });
    expect(spoofLocal.status).toBe(401);
  });

  test('3. Token Broker (/api/client/token) kiểm soát quyền allowTokenBroker và KHÔNG BAO GIỜ lộ refresh_token', async () => {
    const sqlite = storage.getSqlite();
    sqlite.saveProfile({
      name: 'acc-server-1',
      email: 'server1@gmail.com',
      type: 'token',
      tokens: {
        access_token: 'ya29.fresh-access-token-xyz',
        refresh_token: '1//SUPER_SECRET_REFRESH_TOKEN_DO_NOT_LEAK',
        expiry_date: Date.now() + 3600_000,
        token_type: 'Bearer'
      },
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    storage.invalidateCache();

    const keyObj = manager.createApiKey('Client-Win');

    // Mặc định allowTokenBroker = false -> 403
    const forbidden = await httpReq(server, 'GET', '/api/client/token', {
      headers: { Authorization: `Bearer ${keyObj.key}` }
    });
    expect(forbidden.status).toBe(403);
    expect(forbidden.json?.code).toBe('token_broker_forbidden');

    // Bật quyền Token Broker -> 200 trả access_token, không có refresh_token
    security.setKeyScope(sqlite, keyObj.id, { allowTokenBroker: true });
    const tokRes = await httpReq(server, 'GET', '/api/client/token', {
      headers: { Authorization: `Bearer ${keyObj.key}` }
    });
    expect(tokRes.status).toBe(200);
    expect(tokRes.json?.access_token).toBe('ya29.fresh-access-token-xyz');
    expect(tokRes.json?.profile).toBe('acc-server-1');
    expect(tokRes.json?.refresh_token).toBeUndefined();
  });

  test('4. Client Mode chuyển tiếp /v1/chat/completions lên Máy Chủ kèm Bearer Client Key', async () => {
    // Tạo mock Remote Hub Server
    let receivedAuth = '';
    const mockRemote = await new Promise<http.Server>((resolve) => {
      const remoteApp = express();
      remoteApp.use(express.json());
      remoteApp.post('/v1/chat/completions', (req, res) => {
        receivedAuth = String(req.headers.authorization || '');
        res.json({
          id: 'chatcmpl-remote',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from Server Hub' }, finish_reason: 'stop' }]
        });
      });
      const s = remoteApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const remoteAddr = mockRemote.address() as any;
      const sqlite = storage.getSqlite();
      ClientModeManager.saveConfig(sqlite, {
        mode: 'client',
        remoteServerUrl: `http://127.0.0.1:${remoteAddr.port}`,
        remoteClientKey: 'sk-switch-client-secret-999',
        forwardOpenAiToServer: true
      });

      const res = await httpReq(server, 'POST', '/v1/chat/completions', {
        body: { model: 'AI', messages: [{ role: 'user', content: 'ping' }] }
      });

      expect(res.status).toBe(200);
      expect(res.headers['x-route-mode']).toBe('remote-hub-client');
      expect(receivedAuth).toBe('Bearer sk-switch-client-secret-999');
      expect(res.json?.choices?.[0]?.message?.content).toBe('Hello from Server Hub');
    } finally {
      await new Promise<void>((resolve) => mockRemote.close(() => resolve()));
    }
  });

  test('5. Tài khoản đăng nhập (Admin / User), RBAC chặn User vào API Admin, Client Portal & /v1/health publicUrl', async () => {
    const sqlite = storage.getSqlite();
    ClientModeManager.saveConfig(sqlite, {
      mode: 'server',
      publicUrl: 'https://toke.hoangquoc.click'
    });
    sqlite.saveProfile({
      name: 'acc-portal-1',
      email: 'portal1@gmail.com',
      type: 'token',
      tokens: {
        access_token: 'ya29.portal-token-abc',
        refresh_token: '1//SECRET_DO_NOT_EXPOSE',
        expiry_date: Date.now() + 3600_000,
        token_type: 'Bearer'
      },
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    storage.invalidateCache();

    // /v1/health phải trả đúng publicUrl khi mode=server
    const health = await httpReq(server, 'GET', '/v1/health');
    expect(health.status).toBe(200);
    expect(health.json?.openAiProxyUrl).toBe('https://toke.hoangquoc.click/v1');
    expect(health.json?.mode).toBe('server');

    // Khởi tạo Admin đầu tiên
    const setup = await httpReq(server, 'POST', '/api/auth/setup-admin', {
      body: { username: 'rootadmin', password: 'admin-pass-999', allowLocalhostBypass: false }
    });
    expect(setup.status).toBe(200);
    expect(setup.json?.user?.role).toBe('admin');
    const adminToken = setup.json.token;

    // Admin tạo tài khoản User riêng cho máy Client (tự tạo kèm Client Key)
    const createU = await httpReq(server, 'POST', '/api/users', {
      headers: { 'x-admin-token': adminToken },
      body: { username: 'client-pc1', password: 'user-pass-123', role: 'user', allowTokenBroker: true }
    });
    expect(createU.status).toBe(200);
    expect(createU.json?.user?.username).toBe('client-pc1');
    expect(createU.json?.createdKey?.key).toMatch(/^sk-switch-/);

    // User đăng nhập bằng username + password
    const userLogin = await httpReq(server, 'POST', '/api/auth/login', {
      headers: { 'cf-connecting-ip': '198.51.100.7' },
      body: { username: 'client-pc1', password: 'user-pass-123' }
    });
    expect(userLogin.status).toBe(200);
    expect(userLogin.json?.user?.role).toBe('user');
    const userToken = userLogin.json.token;

    // RBAC: User gọi vào API quản trị -> bị chặn 403 admin_role_required
    const forbiddenAdmin = await httpReq(server, 'GET', '/api/secret-admin-probe', {
      headers: { 'cf-connecting-ip': '198.51.100.7', 'x-admin-token': userToken }
    });
    expect(forbiddenAdmin.status).toBe(403);
    expect(forbiddenAdmin.json?.code).toBe('admin_role_required');

    // User truy cập Client Portal (/api/portal/me & /api/portal/pull-token) -> 200
    const portalMe = await httpReq(server, 'GET', '/api/portal/me', {
      headers: { 'cf-connecting-ip': '198.51.100.7', 'x-admin-token': userToken }
    });
    expect(portalMe.status).toBe(200);
    expect(portalMe.json?.apiKey).toBe(createU.json.createdKey.key);
    expect(portalMe.json?.openAiUrl).toBe('https://toke.hoangquoc.click/v1');

    const portalTok = await httpReq(server, 'POST', '/api/portal/pull-token', {
      headers: { 'cf-connecting-ip': '198.51.100.7', 'x-admin-token': userToken }
    });
    expect(portalTok.status).toBe(200);
    expect(portalTok.json?.token?.access_token).toBe('ya29.portal-token-abc');
    expect(portalTok.json?.token?.refresh_token).toBeUndefined();
  });

  test('6. Session đăng nhập bền vững qua SQLite khi khởi tạo lại HubSecurityManager (daemon reload) và bị thu hồi khi logout', async () => {
    const sqlite = storage.getSqlite();
    security.setAdminPassword(sqlite, 'reload-pass-123', false);

    const loginRes = await httpReq(server, 'POST', '/api/auth/login', {
      headers: { 'cf-connecting-ip': '203.0.113.55' },
      body: { username: 'admin', password: 'reload-pass-123' }
    });
    expect(loginRes.status).toBe(200);
    const token = loginRes.json?.token;
    expect(typeof token).toBe('string');

    // Giả lập daemon reload/restart: tạo một instance HubSecurityManager mới hoàn toàn dùng chung SQLite
    const reloadedSecurity = new HubSecurityManager();
    const fakeReq = { headers: { 'x-admin-token': token } } as any;
    const restoredSession = reloadedSecurity.getRequestSession(sqlite, fakeReq);
    expect(restoredSession).not.toBeNull();
    expect(restoredSession?.role).toBe('admin');

    // Thu hồi session trên instance mới (giả lập logout sau khi restart) -> instance khác cũng không còn dùng được token
    reloadedSecurity.revokeSession(token, sqlite);
    const thirdSecurity = new HubSecurityManager();
    expect(thirdSecurity.getRequestSession(sqlite, fakeReq)).toBeNull();
  });
});
