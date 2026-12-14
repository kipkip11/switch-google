import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProfileStorage } from '../src/auth/storage';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';
import { ExternalProviderManager } from '../src/services/externalProviders';
import { createOpenAiRouter, clearRoutingCachesForTesting } from '../src/server/openaiAdapter';

function requestJson(
  server: http.Server,
  method: string,
  urlPath: string,
  body?: any
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }> {
  return new Promise((resolve, reject) => {
    const addr: any = server.address();
    const payload = body ? JSON.stringify(body) : '';
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path: urlPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      },
      (res) => {
        let chunks = '';
        res.on('data', (c) => (chunks += c));
        res.on('end', () => {
          let parsed: any = chunks;
          try {
            parsed = JSON.parse(chunks);
          } catch (_) {}
          resolve({ status: res.statusCode || 0, headers: res.headers, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Model Combo Safe Routing (Strict Official Mode, Sticky Pinning, Provider::Model & Full Context)', () => {
  let tmpDir: string;
  let storage: ProfileStorage;
  let manager: ProfileManager;
  let rotator: AccountRotator;
  let server: http.Server;
  const originalFetch = global.fetch;

  beforeEach(async () => {
    clearRoutingCachesForTesting();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-safe-combo-'));
    storage = new ProfileStorage(tmpDir);
    manager = new ProfileManager(storage);
    rotator = new AccountRotator(manager);

    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use('/v1', createOpenAiRouter(manager, rotator));

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      storage.getSqlite().close();
    } catch (_) {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('1. Lưu & đọc strictOfficialOnly và stickyPinning trong SQLite ModelCombo', () => {
    const created = manager.createCombo(
      'SafeCombo',
      'smart-routing',
      ['openrouter::deepseek/deepseek-r1', 'google_official::gemini-2.5-pro'],
      { strictOfficialOnly: true, stickyPinning: true }
    );
    expect(created.strictOfficialOnly).toBe(true);
    expect(created.stickyPinning).toBe(true);

    const reloaded = manager.getCombos().find((c) => c.id === created.id);
    expect(reloaded).toBeDefined();
    expect(reloaded?.strictOfficialOnly).toBe(true);
    expect(reloaded?.stickyPinning).toBe(true);

    const updated = manager.updateCombo(created.id, { strictOfficialOnly: false, stickyPinning: false });
    expect(updated?.strictOfficialOnly).toBe(false);
    expect(updated?.stickyPinning).toBe(false);
  });

  test('2. Strict Safe Mode chặn 100% rò rỉ sang daily-cloudcode-pa.googleapis.com khi External Provider tắt (tái hiện bug Combo AI cũ)', async () => {
    // Có sẵn tài khoản OAuth/Token Google trong pool
    manager.addDirectTokenProfile('google-oauth-user', 'user@example.com', 'fake-oauth-token', 'fake-refresh', Date.now() + 3600000);

    // Chỉ bật OpenRouter với 1 model, nhưng Combo lại chứa thêm deepseek-v3 (không bật provider deepseek)
    const sqlite = storage.getSqlite();
    ExternalProviderManager.saveProviders(sqlite, [
      {
        id: 'openrouter',
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-test',
        enabled: true,
        priority: 1,
        models: ['baidu/ernie-5.5-flash-preview:free'],
        isFree: true
      }
    ]);

    const combo = manager.createCombo(
      'AI',
      'smart-routing',
      ['openrouter::baidu/ernie-5.5-flash-preview:free', 'deepseek-v3'],
      { strictOfficialOnly: true, stickyPinning: true }
    );
    manager.setSystemActiveCombo(combo.id, true);

    const calledUrls: string[] = [];
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      calledUrls.push(u);
      // OpenRouter trả 429 để kích hoạt failover sang model tiếp theo (deepseek-v3)
      return {
        ok: false,
        status: 429,
        text: async () => 'Rate limit exceeded'
      } as any;
    }) as any;

    const resp = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'AI',
      messages: [
        { role: 'system', content: 'You are a helpful coding assistant.' },
        { role: 'user', content: 'Hãy kiểm tra toàn bộ dự án giúp tôi' }
      ],
      tools: [
        { type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }
      ]
    });

    // Strict Safe Mode (strictOfficialOnly: true) phải chặn 100% rò rỉ sang Google CloudCode OAuth
    expect(resp.status).toBeGreaterThanOrEqual(400);
    expect(calledUrls.some((u) => u.includes('openrouter.ai'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('daily-cloudcode-pa.googleapis.com'))).toBe(false);
  });

  test('3. Khử trùng lặp không xóa nhầm nhiều External Providers (deepseek-v3 vs deepseek-r1 vs gpt-4o) & tôn trọng cooldown 429', async () => {
    const sqlite = storage.getSqlite();
    ExternalProviderManager.saveProviders(sqlite, [
      {
        id: 'deepseek',
        name: 'DeepSeek Direct',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-ds-test',
        enabled: true,
        priority: 1,
        models: ['deepseek-v3', 'deepseek-r1'],
        isFree: false
      },
      {
        id: 'openrouter',
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-test',
        enabled: true,
        priority: 2,
        models: ['openai/gpt-4o'],
        isFree: false
      }
    ]);

    const combo = manager.createCombo(
      'MultiSafe',
      'fallback',
      ['deepseek::deepseek-v3', 'deepseek::deepseek-r1', 'openrouter::openai/gpt-4o'],
      { strictOfficialOnly: true, stickyPinning: true }
    );
    manager.setSystemActiveCombo(combo.id, true);

    const calledModels: string[] = [];
    global.fetch = jest.fn(async (_url: any, init: any) => {
      const parsedBody = JSON.parse(init.body);
      calledModels.push(parsedBody.model);
      if (parsedBody.model === 'deepseek-v3') {
        return { ok: false, status: 429, text: async () => '429 limit' } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: `ok from ${parsedBody.model}` }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
        })
      } as any;
    }) as any;

    // Request 1: deepseek-v3 bị 429 -> failover sang deepseek-r1 thành công
    const r1 = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'MultiSafe',
      messages: [{ role: 'user', content: 'Hello' }]
    });
    expect(r1.status).toBe(200);
    expect(r1.headers['x-model-used']).toBe('deepseek-r1');
    expect(calledModels).toEqual(['deepseek-v3', 'deepseek-r1']);

    // Request 2 ngay sau đó: deepseek-v3 đang cooldown -> phải bỏ qua thẳng sang deepseek-r1 (không bắn lặp vào deepseek-v3!)
    calledModels.length = 0;
    const r2 = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'MultiSafe',
      messages: [{ role: 'user', content: 'Hello 2' }]
    });
    expect(r2.status).toBe(200);
    expect(calledModels).toEqual(['deepseek-r1']);
  });

  test('4. Official Google API Key giữ nguyên 100% ngữ cảnh gốc (KHÔNG compact, KHÔNG rewrite prompt) & chặn OAuth khi Strict Safe Mode bật', async () => {
    // Có cả 1 OAuth token và 1 Official API Key
    manager.addDirectTokenProfile('oauth-risky', 'risky@example.com', 'oauth-access', 'oauth-refresh', Date.now() + 3600000);
    manager.addApiKeyProfile('google-official-key', 'AIzaSyFakeOfficialKey12345', 'official@example.com');

    const combo = manager.createCombo(
      'OfficialGemini',
      'fallback',
      ['google_official::gemini-2.5-pro'],
      { strictOfficialOnly: true, stickyPinning: true }
    );
    manager.setSystemActiveCombo(combo.id, true);

    let capturedUrl = '';
    let capturedBody: any = null;
    global.fetch = jest.fn(async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { role: 'model', parts: [{ text: 'Official OK' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 }
        })
      } as any;
    }) as any;

    // Tạo 50 tin nhắn dài để chứng minh KHÔNG bị compactMessagesWindow cắt bớt
    const longMessages: any[] = [{ role: 'system', content: 'You are Hermes Agent built by Nous Research.' }];
    for (let i = 0; i < 48; i++) {
      longMessages.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `Turn #${i} original marker` });
    }
    longMessages.push({ role: 'user', content: 'Final question' });

    const resp = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'OfficialGemini',
      messages: longMessages
    });

    expect(resp.status).toBe(200);
    expect(resp.headers['x-route-mode']).toBe('google-official-api');
    expect(capturedUrl).toContain('generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent');
    expect(capturedUrl).not.toContain('daily-cloudcode-pa.googleapis.com');
    // Giữ nguyên 100% system prompt gốc (không bị rewrite thành Antigravity/DeepMind)
    expect(capturedBody.systemInstruction.parts[0].text).toBe('You are Hermes Agent built by Nous Research.');
    // Giữ nguyên 49 non-system messages (không bị cắt bởi compactMessagesWindow)
    expect(capturedBody.contents.length).toBe(49);
    expect(capturedBody.contents[0].parts[0].text).toBe('Turn #0 original marker');
  });

  test('5. Sticky Pinning giữ nguyên model trong suốt chuỗi tool calling dù độ phức tạp biến đổi', async () => {
    const sqlite = storage.getSqlite();
    ExternalProviderManager.saveProviders(sqlite, [
      {
        id: 'openrouter',
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-or-test',
        enabled: true,
        priority: 1,
        models: ['anthropic/claude-sonnet-4', 'google/gemini-2.5-flash'],
        isFree: false
      }
    ]);

    const combo = manager.createCombo(
      'StickySmart',
      'smart-routing',
      ['openrouter::anthropic/claude-sonnet-4', 'openrouter::google/gemini-2.5-flash'],
      { strictOfficialOnly: true, stickyPinning: true }
    );
    manager.setSystemActiveCombo(combo.id, true);

    const calledModels: string[] = [];
    global.fetch = jest.fn(async (_url: any, init: any) => {
      const body = JSON.parse(init.body);
      calledModels.push(body.model);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'chatcmpl-sticky',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
        })
      } as any;
    }) as any;

    const sys = { role: 'system', content: 'Project Alpha Agent' };
    const firstUser = {
      role: 'user',
      content: 'Hãy phân tích kiến trúc, viết code refactor toàn bộ module authentication và chạy test kiểm tra lỗi.'
    };

    // Lượt 1: tác vụ phức tạp -> SmartRouter chọn model Smart (claude-sonnet-4) và ghim phiên
    const r1 = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'StickySmart',
      messages: [sys, firstUser],
      tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }]
    });
    expect(r1.status).toBe(200);
    expect(calledModels[0]).toBe('anthropic/claude-sonnet-4');

    // Lượt 2: tiếp nối chuỗi tool (tin nhắn cuối là role='tool' ngắn) -> Sticky Pinning phải giữ nguyên claude-sonnet-4 thay vì nhảy sang flash!
    const r2 = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'StickySmart',
      messages: [
        sys,
        firstUser,
        { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: 'ok' }
      ]
    });
    expect(r2.status).toBe(200);
    expect(calledModels[1]).toBe('anthropic/claude-sonnet-4');
  });

  test('Combo khóa cứng danh sách model & port: không nhảy sang External Provider ngoài Combo và tự dọn activeModel khi xóa', async () => {
    const sqlite = manager.getStorage().getSqlite();
    ExternalProviderManager.saveProviders(sqlite, [
      {
        id: 'prov_a',
        name: 'Provider A',
        baseUrl: 'https://prov-a.example.com/v1',
        apiKey: 'sk-a',
        models: ['model-a'],
        enabled: true,
        priority: 1,
        isFree: false
      },
      {
        id: 'prov_b',
        name: 'Provider B (Out of Combo)',
        baseUrl: 'https://prov-b.example.com/v1',
        apiKey: 'sk-b',
        models: ['model-b'],
        enabled: true,
        priority: 2,
        isFree: false
      }
    ]);

    const created = manager.createCombo(
      'IsolatedCombo',
      'fallback',
      ['prov_b::model-b', 'prov_a::model-a'],
      { strictOfficialOnly: false, stickyPinning: false } // strictOfficialOnly = false -> vẫn KHÔNG được rò rỉ sang provider ngoài Combo
    );
    manager.setActiveModelInCombo(created.id, 'prov_b::model-b');

    // Xóa prov_b::model-b (đang là activeModel) -> activeModel phải tự cập nhật sang prov_a::model-a
    const updated = manager.removeModelFromCombo(created.id, 'prov_b::model-b');
    expect(updated?.models).toEqual(['prov_a::model-a']);
    expect(updated?.activeModel).toBe('prov_a::model-a');

    const calledUrls: string[] = [];
    global.fetch = jest.fn(async (url: any) => {
      calledUrls.push(String(url));
      return {
        ok: false,
        status: 503,
        text: async () => '{"error":{"message":"No available channel for model-a"}}'
      } as any;
    }) as any;

    const res = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'IsolatedCombo',
      messages: [{ role: 'user', content: 'Hello' }]
    });

    expect(res.status).toBeGreaterThanOrEqual(400);
    // Chỉ gọi đúng prov-a (model trong combo), tuyệt đối không nhảy sang prov-b dù prov-b đang enabled
    expect(calledUrls.length).toBe(1);
    expect(calledUrls[0]).toContain('prov-a.example.com');
    expect(calledUrls.some((u) => u.includes('prov-b.example.com'))).toBe(false);
  });

  test('Combo xoay vòng (round-robin) & lưu phiên (stickyPinning) trên nhiều port cùng chứa 1 model + failover giữa các port đó', async () => {
    const sqlite = storage.getSqlite();
    ExternalProviderManager.saveProviders(sqlite, [
      {
        id: 'prov_1',
        name: 'Port 1 (Model X)',
        baseUrl: 'https://port1.example.com/v1',
        apiKey: 'sk-1',
        models: ['claude-3-7-sonnet'],
        enabled: true,
        priority: 1,
        isFree: false
      },
      {
        id: 'prov_2',
        name: 'Port 2 (Model X)',
        baseUrl: 'https://port2.example.com/v1',
        apiKey: 'sk-2',
        models: ['claude-3-7-sonnet'],
        enabled: true,
        priority: 2,
        isFree: false
      },
      {
        id: 'prov_other',
        name: 'Port Khác (Không có Model X)',
        baseUrl: 'https://other.example.com/v1',
        apiKey: 'sk-3',
        models: ['gpt-4o'],
        enabled: true,
        priority: 3,
        isFree: false
      }
    ]);

    const combo = manager.createCombo(
      'SharedModelCombo',
      'round-robin',
      ['claude-3-7-sonnet'],
      { strictOfficialOnly: true, stickyPinning: true }
    );
    manager.setSystemActiveCombo(combo.id, true);
    rotator.setRotationConfig({ strategy: 'round-robin', requestsPerTurn: 1 });

    const calledUrls: string[] = [];
    let failPort1 = false;
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      calledUrls.push(u);
      if (failPort1 && u.includes('port1.example.com')) {
        return { ok: false, status: 429, text: async () => 'rate limit' } as any;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'chatcmpl-multiport',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
        })
      } as any;
    }) as any;

    // Phiên 1 lượt đầu -> Port 1
    const r1 = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'SharedModelCombo',
      messages: [{ role: 'user', content: 'Session A question 1' }]
    });
    expect(r1.status).toBe(200);
    expect(calledUrls[0]).toContain('port1.example.com');

    // Phiên 2 mới hoàn toàn -> Xoay vòng sang Port 2 (KHÔNG đụng prov_other vì prov_other không có claude-3-7-sonnet)
    const r2 = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'SharedModelCombo',
      messages: [{ role: 'user', content: 'Session B question 1' }]
    });
    expect(r2.status).toBe(200);
    expect(calledUrls[1]).toContain('port2.example.com');

    // Tiếp nối Phiên 1 (hội thoại thường user -> assistant -> user, không có tool) -> Lưu phiên giữ nguyên Port 1!
    const r1Follow = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'SharedModelCombo',
      messages: [
        { role: 'user', content: 'Session A question 1' },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'Session A question 2' }
      ]
    });
    expect(r1Follow.status).toBe(200);
    expect(calledUrls[2]).toContain('port1.example.com');

    // Nếu Port 1 gặp 429 -> tự failover ngay sang Port 2 (cùng chứa claude-3-7-sonnet)
    failPort1 = true;
    const r1Failover = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'SharedModelCombo',
      messages: [
        { role: 'user', content: 'Session A question 1' },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'Session A question 3' }
      ]
    });
    expect(r1Failover.status).toBe(200);
    expect(calledUrls[3]).toContain('port1.example.com');
    expect(calledUrls[4]).toContain('port2.example.com');
    expect(calledUrls.some((u) => u.includes('other.example.com'))).toBe(false);
  });

  test('google_official::* luôn chỉ chạy cổng api_key ngay cả khi strictOfficialOnly=false', async () => {
    manager.addDirectTokenProfile('oauth-risky-2', 'risky2@example.com', 'oauth-acc', 'oauth-ref', Date.now() + 3600000);
    manager.addApiKeyProfile('google-official-key-2', 'AIzaSyFakeOfficialKey99999', 'official2@example.com');

    const combo = manager.createCombo(
      'OfficialEvenWhenPermissive',
      'fallback',
      ['google_official::gemini-2.5-pro'],
      { strictOfficialOnly: false, stickyPinning: false }
    );
    manager.setSystemActiveCombo(combo.id, true);

    let capturedUrl = '';
    global.fetch = jest.fn(async (url: any) => {
      capturedUrl = String(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { role: 'model', parts: [{ text: 'Official OK' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
        })
      } as any;
    }) as any;

    const resp = await requestJson(server, 'POST', '/v1/chat/completions', {
      model: 'OfficialEvenWhenPermissive',
      messages: [{ role: 'user', content: 'Hi' }]
    });
    expect(resp.status).toBe(200);
    expect(resp.headers['x-route-mode']).toBe('google-official-api');
    expect(capturedUrl).toContain('generativelanguage.googleapis.com');
  });
});
