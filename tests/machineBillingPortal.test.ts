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
import { ExternalProviderManager } from '../src/services/externalProviders';
import { CostCalculator } from '../src/services/costCalculator';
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

describe('System Audit Fixes: Registration, RBAC Localhost Guard, Service Scoping, Persistent Machines & Cost Billing', () => {
  let tmpDir: string;
  let storage: ProfileStorage;
  let manager: ProfileManager;
  let rotator: AccountRotator;
  let security: HubSecurityManager;
  let server: http.Server;
  const originalFetch = global.fetch;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-billing-test-'));
    storage = new ProfileStorage(tmpDir);
    manager = new ProfileManager(storage);
    rotator = new AccountRotator(manager);
    security = new HubSecurityManager();

    const app = express();
    app.use(express.json());
    app.use(createAdminAuthMiddleware(manager, security));
    registerHubRoutes(app, manager, rotator, security);
    app.get('/api/admin-secret', (_req, res) => res.json({ ok: true }));
    app.use('/v1', createOpenAiRouter(manager, rotator, 1909));

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      storage.getSqlite().close();
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('1. RBAC Localhost Guard chặn User ngay cả trên localhost & Tự đăng ký User tạo Profile riêng theo chính sách Admin', async () => {
    const sqlite = storage.getSqlite();

    // Khởi tạo Admin với allowLocalhostBypass = true
    const setup = await httpReq(server, 'POST', '/api/auth/setup-admin', {
      body: { username: 'admin', password: 'admin-password', allowLocalhostBypass: true }
    });
    expect(setup.status).toBe(200);
    const adminToken = setup.json.token;

    // Admin cấu hình chính sách đăng ký: chỉ cho phép sandbase_ai, ngân sách 100.000đ
    const polRes = await httpReq(server, 'PUT', '/api/hub/registration-policy', {
      headers: { 'x-admin-token': adminToken },
      body: {
        allowSelfRegister: true,
        autoApprove: true,
        defaultAllowedServices: ['sandbase_ai'],
        defaultAllowTokenBroker: false,
        defaultBudgetLimitVnd: 100000
      }
    });
    expect(polRes.status).toBe(200);

    // Người dùng mới tự đăng ký tài khoản
    const reg = await httpReq(server, 'POST', '/api/auth/register', {
      headers: { 'cf-connecting-ip': '198.51.100.42' },
      body: { username: 'phong-ketoan', displayName: 'Phòng Kế Toán', password: 'user-pass-123' }
    });
    expect(reg.status).toBe(200);
    expect(reg.json?.user?.role).toBe('user');
    expect(reg.json?.user?.allowedServices).toEqual(['sandbase_ai']);
    expect(reg.json?.createdKey?.key).toMatch(/^sk-switch-/);
    const userToken = reg.json.token;

    // BUGFIX CHECK: User gửi session token từ localhost (không có cf-connecting-ip) vẫn PHẢI bị chặn 403 trên Admin API!
    const localEscalationAttempt = await httpReq(server, 'GET', '/api/admin-secret', {
      headers: { 'x-admin-token': userToken }
    });
    expect(localEscalationAttempt.status).toBe(403);
    expect(localEscalationAttempt.json?.code).toBe('admin_role_required');

    // Khi Admin tắt đăng ký -> POST /api/auth/register phải trả 403
    await httpReq(server, 'PUT', '/api/hub/registration-policy', {
      headers: { 'x-admin-token': adminToken },
      body: { allowSelfRegister: false }
    });
    const blockedReg = await httpReq(server, 'POST', '/api/auth/register', {
      body: { username: 'user-other', password: 'pass-other' }
    });
    expect(blockedReg.status).toBe(403);
    expect(blockedReg.json?.code).toBe('registration_disabled');

    // User kiểm tra Workspace Profile (/api/portal/me): chỉ thấy đúng sandbase_ai
    const portalMe = await httpReq(server, 'GET', '/api/portal/me', {
      headers: { 'x-admin-token': userToken }
    });
    expect(portalMe.status).toBe(200);
    expect(portalMe.json?.availableServices.map((s: any) => s.id)).toEqual(['sandbase_ai']);
    expect(portalMe.json?.billing?.budgetLimitVnd).toBe(100000);
    expect(sqlite).toBeDefined();
  });

  test('2. Ép quyền dịch vụ trên /v1/*, theo dõi từng máy bền vững trong SQLite, tính đúng chi phí VNĐ & chặn vượt ngân sách', async () => {
    const sqlite = storage.getSqlite();
    ExternalProviderManager.saveProviders(sqlite, [
      {
        id: 'sandbase_ai',
        name: 'SandBase AI',
        baseUrl: 'https://api.sandbase.ai/v1',
        apiKey: 'sk-sb-test',
        enabled: true,
        priority: 1,
        models: ['deepseek/deepseek-v4-flash'],
        isFree: false
      },
      {
        id: 'deepseek',
        name: 'DeepSeek Official',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-ds-test',
        enabled: true,
        priority: 2,
        models: ['deepseek-chat'],
        isFree: false
      }
    ]);

    // Cấu hình bảng giá rõ ràng cho sandbase_ai: 100.000đ / 1M input, 200.000đ / 1M output
    CostCalculator.saveConfig(sqlite, {
      usdToVndRate: 25000,
      serviceRates: {
        sandbase_ai: { inputPer1MVnd: 100000, outputPer1MVnd: 200000 }
      }
    });

    const keyObj = manager.createApiKey('User:may-designer');
    const user = security.createUser(sqlite, {
      username: 'may-designer',
      displayName: 'Máy Designer',
      password: 'designer-pass',
      role: 'user',
      linkedKeyId: keyObj.id,
      allowedServices: ['sandbase_ai'],
      allowedCombos: ['*'],
      preferredModel: 'sandbase_ai::deepseek/deepseek-v4-flash',
      budgetLimitVnd: 500
    });

    // /v1/models với key của user chỉ trả các model của sandbase_ai, không có deepseek::deepseek-chat
    const modelsRes = await httpReq(server, 'GET', '/v1/models', {
      headers: { Authorization: `Bearer ${keyObj.key}` }
    });
    expect(modelsRes.status).toBe(200);
    const modelIds = (modelsRes.json?.data || []).map((m: any) => m.id);
    expect(modelIds).toContain('sandbase_ai::deepseek/deepseek-v4-flash');
    expect(modelIds).not.toContain('deepseek::deepseek-chat');

    // Gọi dịch vụ không được cấp (deepseek::deepseek-chat) -> bị chặn 403
    const deniedRes = await httpReq(server, 'POST', '/v1/chat/completions', {
      headers: { Authorization: `Bearer ${keyObj.key}` },
      body: { model: 'deepseek::deepseek-chat', messages: [{ role: 'user', content: 'hi' }] }
    });
    expect(deniedRes.status).toBe(403);
    expect(deniedRes.json?.error?.code).toBe('service_not_allowed');

    // Mock upstream phản hồi 1.000.000 prompt + 1.000.000 completion tokens = 300.000đ
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'application/json']]),
      text: async () =>
        JSON.stringify({
          id: 'chatcmpl-sb',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Xong!' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000 }
        }),
      json: async () => ({
        id: 'chatcmpl-sb',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Xong!' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, total_tokens: 2_000_000 }
      })
    })) as any;

    // Máy 1 gọi với model='default' -> tự dùng preferredModel của Profile ('sandbase_ai::deepseek/deepseek-v4-flash')
    const okRes = await httpReq(server, 'POST', '/v1/chat/completions', {
      headers: {
        Authorization: `Bearer ${keyObj.key}`,
        'X-Client-Machine': 'Win-PC-Design01',
        'X-Client-Platform': 'win32/x64'
      },
      body: { model: 'default', messages: [{ role: 'user', content: 'Render spec' }] }
    });
    expect(okRes.status).toBe(200);

    // Kiểm tra persistence: tạo instance HubSecurityManager mới (mô phỏng daemon restart) vẫn đọc đủ máy & chi phí!
    const reloadedSecurity = new HubSecurityManager();
    const machines = reloadedSecurity.getMachineTelemetry(sqlite, user.id);
    expect(machines.length).toBe(1);
    expect(machines[0].machineName).toBe('Win-PC-Design01');
    expect(machines[0].totalTokens).toBe(2_000_000);
    expect(machines[0].costVnd).toBe(300000); // 100k input + 200k output

    const summary = reloadedSecurity.getUserBillingSummary(sqlite, user.id);
    expect(summary.costVnd).toBe(300000);
    expect(summary.totalTokens).toBe(2_000_000);

    // Vì chi phí đã dùng (300.000đ) vượt ngân sách Admin cấp (500đ), request tiếp theo phải bị chặn 402 budget_exceeded
    const overBudgetRes = await httpReq(server, 'POST', '/v1/chat/completions', {
      headers: {
        Authorization: `Bearer ${keyObj.key}`,
        'X-Client-Machine': 'Win-PC-Design01'
      },
      body: { model: 'default', messages: [{ role: 'user', content: 'More work' }] }
    });
    expect(overBudgetRes.status).toBe(402);
    expect(overBudgetRes.json?.error?.code).toBe('budget_exceeded');
  });
});
