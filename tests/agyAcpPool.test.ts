import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import http from 'http';
import { ProfileStorage } from '../src/auth/storage';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';
import { createOpenAiRouter } from '../src/server/openaiAdapter';
import {
  AgyAcpPool,
  buildIsolatedAgyEnv,
  parseAgyUsageJson,
  resolveIsolatedAgyProfileDirs
} from '../src/services/agyAcpPool';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sendJsonRequest(
  server: http.Server,
  reqPath: string,
  body: any
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as any;
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path: reqPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c.toString()));
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, text: data }));
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

describe('AgyAcpPool — Multi-Account Isolation, Quota Parsing & OpenAI Adapter Routing', () => {
  test('parseAgyUsageJson trích xuất đầy đủ quota 5h và weekly cho Gemini & Claude', () => {
    const sampleStdout = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: 0.22, reset_time: '2026-12-09T11:34:32Z' },
                { id: 'gemini-5h', name: 'Five Hour', window: '5h', remaining_fraction: 0.96, reset_time: '2026-12-05T10:01:29Z' }
              ]
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { id: '3p-weekly', name: 'Weekly', window: 'weekly', remaining_fraction: 0.77, reset_time: '2026-12-09T13:49:21Z' },
                { id: '3p-5h', name: 'Five Hour', window: '5h', remaining_fraction: 1.0, reset_time: '1970-01-01T00:00:00Z' }
              ]
            }
          ]
        }
      }
    });

    const parsed = parseAgyUsageJson('acp-1', sampleStdout);
    expect(parsed.available).toBe(true);
    expect(parsed.gemini5hPercent).toBe(96);
    expect(parsed.geminiWeeklyPercent).toBe(22);
    expect(parsed.claude5hPercent).toBe(100);
    expect(parsed.claudeWeeklyPercent).toBe(77);
    expect(parsed.groups).toHaveLength(2);
  });

  test('resolveIsolatedAgyProfileDirs sinh đường dẫn cô lập an toàn', () => {
    const dirs = resolveIsolatedAgyProfileDirs('/tmp/sg-test', 'My Account #1');
    expect(dirs.slug).toBe('my-account-1');
    expect(dirs.rootDir).toBe(path.join('/tmp/sg-test', 'agy-profiles', 'my-account-1'));
    expect(dirs.geminiDir).toBe(path.join(dirs.rootDir, '.gemini'));
    expect(dirs.appDataDir).toBe(path.join(dirs.geminiDir, 'antigravity-cli'));
  });

  test('AgyAcpPool tự động failover sang tài khoản ACP thứ 2 khi tài khoản 1 gặp lỗi 429 quota', async () => {
    const calledKeys: string[] = [];
    const pool = new AgyAcpPool({
      clientFactory: (opts) =>
        ({
          profileKey: opts.profileKey,
          isRunning: () => true,
          isBusy: () => false,
          getLastActivityAt: () => Date.now(),
          getCachedModels: () => [],
          getCachedTier: () => ({ name: 'Google AI Pro' }),
          shutdown: jest.fn(),
          runPrompt: jest.fn(async () => {
            calledKeys.push(opts.profileKey);
            if (opts.profileKey === 'acp-1') {
              const err: any = new Error('429 RESOURCE_EXHAUSTED');
              err.status = 429;
              throw err;
            }
            return {
              text: 'OK from acp-2',
              reasoning: '',
              stopReason: 'end_turn',
              modelId: 'gemini-4-neon-high',
              usage: {
                inputTokens: 10,
                outputTokens: 5,
                cachedReadTokens: 0,
                cachedWriteTokens: 0,
                thoughtTokens: 0,
                totalTokens: 15
              },
              tier: { name: 'Google AI Ultra' },
              availableModels: []
            };
          })
        } as any)
    });

    const accounts = [
      { key: 'acp-1', email: 'acc1@gmail.com' },
      { key: 'acp-2', email: 'acc2@gmail.com' }
    ];

    const res = await pool.executeCompletionWithFailover({
      accounts,
      promptBlocks: [{ type: 'text', text: 'Hello' }],
      modelId: 'gemini-4-neon-high'
    });

    expect(res.accountKey).toBe('acp-2');
    expect(res.text).toBe('OK from acp-2');
    expect(calledKeys).toEqual(['acp-1', 'acp-2']);
    expect(pool.getCooldownRemainingSeconds('acp-1')).toBeGreaterThan(0);

    // Lần gọi kế tiếp phải đi thẳng vào acp-2 vì acp-1 đang cooldown
    calledKeys.length = 0;
    const res2 = await pool.executeCompletionWithFailover({
      accounts,
      promptBlocks: [{ type: 'text', text: 'Second turn' }],
      modelId: 'gemini-4-neon-high'
    });
    expect(res2.accountKey).toBe('acp-2');
    expect(calledKeys).toEqual(['acp-2']);

    pool.shutdownAll();
  });

  test('ProfileManager + OpenAI Adapter định tuyến agy_acp (stream + non-stream), cập nhật planTier và dọn thư mục khi xóa', async () => {
    const tmpDir = makeTempDir('sg-acp-e2e-');
    const storage = new ProfileStorage(tmpDir);
    const manager = new ProfileManager(storage);
    const rotator = new AccountRotator(manager);

    const p1 = manager.addAgyAcpProfile('acp-pro-1', 'pro1@gmail.com');
    expect(p1.type).toBe('agy_acp');
    expect(p1.deviceProfile?.agyAppDataDir).toBeDefined();
    expect(fs.existsSync(p1.deviceProfile!.agyAppDataDir!)).toBe(true);

    const mockPool = new AgyAcpPool({
      clientFactory: (opts) =>
        ({
          profileKey: opts.profileKey,
          isRunning: () => true,
          isBusy: () => false,
          getLastActivityAt: () => Date.now(),
          getCachedModels: () => [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }],
          getCachedTier: () => ({ name: 'Google AI Pro' }),
          shutdown: jest.fn(),
          runPrompt: jest.fn(async (promptOpts: any) => {
            promptOpts.onReasoningDelta?.('Đang suy nghĩ...');
            promptOpts.onTextDelta?.('Xin chào từ Persistent ACP!');
            return {
              text: 'Xin chào từ Persistent ACP!',
              reasoning: 'Đang suy nghĩ...',
              stopReason: 'end_turn',
              modelId: promptOpts.modelId || 'gemini-4-neon-high',
              usage: {
                inputTokens: 20,
                outputTokens: 10,
                cachedReadTokens: 0,
                cachedWriteTokens: 0,
                thoughtTokens: 4,
                totalTokens: 30
              },
              tier: { name: 'Google AI Pro' },
              availableModels: []
            };
          })
        } as any)
    });

    const app = express();
    app.use(express.json());
    app.use('/v1', createOpenAiRouter(manager, rotator, 1909, { agyPool: mockPool }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      // 1. Non-stream với model agy::gemini-4-neon-high
      const r1 = await sendJsonRequest(server, '/v1/chat/completions', {
        model: 'agy::gemini-4-neon-high',
        stream: false,
        messages: [{ role: 'user', content: 'Hi' }]
      });
      expect(r1.status).toBe(200);
      expect(r1.headers['x-route-mode']).toBe('agy-acp');
      expect(r1.headers['x-account-used']).toBe('acp-pro-1');
      const body1 = JSON.parse(r1.text);
      expect(body1.choices[0].message.content).toBe('Xin chào từ Persistent ACP!');
      expect(body1.choices[0].message.reasoning_content).toBe('Đang suy nghĩ...');
      expect(body1.usage.total_tokens).toBe(30);

      // Xác minh planTier được tự động cập nhật từ _meta.antigravity.tier
      expect(manager.getRawProfile('acp-pro-1')?.planTier).toBe('Google AI Pro');

      // 2. Auto-route khi active profile là agy_acp và client gọi tên model không có tiền tố agy:: (stream: true)
      const r2 = await sendJsonRequest(server, '/v1/chat/completions', {
        model: 'claude-sonnet-5-5-high',
        stream: true,
        messages: [{ role: 'user', content: 'Stream test' }]
      });
      expect(r2.status).toBe(200);
      expect(r2.headers['x-route-mode']).toBe('agy-acp');
      expect(r2.text).toContain('Xin chào từ Persistent ACP!');
      expect(r2.text).toContain('data: [DONE]');

      // 3. Xóa profile phải dọn sạch thư mục cô lập
      const isolatedRoot = p1.deviceProfile!.agyRootDir!;
      expect(fs.existsSync(isolatedRoot)).toBe(true);
      expect(manager.deleteProfile('acp-pro-1')).toBe(true);
      expect(fs.existsSync(isolatedRoot)).toBe(false);
    } finally {
      mockPool.shutdownAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('buildIsolatedAgyEnv sets complete Windows profile env vars (USERPROFILE, HOMEDRIVE, HOMEPATH, APPDATA, LOCALAPPDATA)', () => {
    const winEnv = buildIsolatedAgyEnv(
      'C:\\Users\\quoc\\.switch-google\\agy-profiles\\acc1',
      { PATH: 'C:\\Windows\\System32' },
      'win32'
    );
    expect(winEnv.HOME).toBe('C:\\Users\\quoc\\.switch-google\\agy-profiles\\acc1');
    expect(winEnv.USERPROFILE).toBe('C:\\Users\\quoc\\.switch-google\\agy-profiles\\acc1');
    expect(winEnv.HOMEDRIVE).toBe('C:');
    expect(winEnv.HOMEPATH).toBe('\\Users\\quoc\\.switch-google\\agy-profiles\\acc1');
    expect(winEnv.APPDATA).toBe('C:\\Users\\quoc\\.switch-google\\agy-profiles\\acc1\\AppData\\Roaming');
    expect(winEnv.LOCALAPPDATA).toBe('C:\\Users\\quoc\\.switch-google\\agy-profiles\\acc1\\AppData\\Local');

    const macEnv = buildIsolatedAgyEnv('/Users/quoc/.switch-google/agy-profiles/acc1', {}, 'darwin');
    expect(macEnv.HOME).toBe('/Users/quoc/.switch-google/agy-profiles/acc1');
    expect(macEnv.USERPROFILE).toBeUndefined();
    expect(macEnv.APPDATA).toBeUndefined();
  });

  test('per-family quota cooldown skips exhausted Gemini ACP models immediately and fails over to Claude ACP', async () => {
    const tmpDir = makeTempDir('sg-acp-family-');
    const storage = new ProfileStorage(tmpDir);
    const manager = new ProfileManager(storage);
    const rotator = new AccountRotator(manager);

    manager.addAgyAcpProfile('acp-single', 'single@gmail.com');
    const combo = manager.createCombo(
      'AcpFamilyCombo',
      'fallback',
      ['agy::gemini-4-neon-high', 'agy::gemini-4-carbon-high', 'agy::claude-sonnet-5-5-high'],
      { strictOfficialOnly: true, stickyPinning: true }
    );
    manager.setSystemActiveCombo(combo.id, true);

    const attemptedModels: string[] = [];
    const mockPool = new AgyAcpPool({
      clientFactory: (opts) =>
        ({
          profileKey: opts.profileKey,
          isRunning: () => true,
          isBusy: () => false,
          getLastActivityAt: () => Date.now(),
          getCachedModels: () => [],
          getCachedTier: () => ({ name: 'Google AI Pro' }),
          shutdown: jest.fn(),
          runPrompt: jest.fn(async (promptOpts: any) => {
            attemptedModels.push(promptOpts.modelId);
            if (String(promptOpts.modelId).includes('gemini')) {
              const err: any = new Error('Individual quota reached. Resets in 2h9m31s.');
              err.status = 429;
              err.retryAfterSeconds = 7771;
              throw err;
            }
            return {
              text: 'OK from Claude ACP!',
              reasoning: '',
              stopReason: 'end_turn',
              modelId: promptOpts.modelId,
              usage: {
                inputTokens: 10,
                outputTokens: 5,
                cachedReadTokens: 0,
                cachedWriteTokens: 0,
                thoughtTokens: 0,
                totalTokens: 15
              },
              availableModels: []
            };
          })
        } as any)
    });

    const app = express();
    app.use(express.json());
    app.use('/v1', createOpenAiRouter(manager, rotator, 1909, { agyPool: mockPool }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      // Turn 1: gemini-4-neon-high hits 429 -> skips gemini-4-carbon-high (same family!) -> succeeds on claude-sonnet-5-5-high
      const r1 = await sendJsonRequest(server, '/v1/chat/completions', {
        model: 'AcpFamilyCombo',
        stream: false,
        messages: [{ role: 'user', content: 'Hello' }]
      });
      expect(r1.status).toBe(200);
      expect(JSON.parse(r1.text).choices[0].message.content).toBe('OK from Claude ACP!');
      expect(attemptedModels).toEqual(['gemini-4-neon-high', 'claude-sonnet-5-5-high']);

      // Gemini family is on cooldown (~7771s), Claude family is NOT on cooldown (0s)
      expect(mockPool.getCooldownRemainingSeconds('acp-single', 'gemini-4-carbon-high')).toBeGreaterThan(7000);
      expect(mockPool.getCooldownRemainingSeconds('acp-single', 'claude-sonnet-5-5-high')).toBe(0);

      // Turn 2: goes straight to claude-sonnet-5-5-high without touching any Gemini model
      attemptedModels.length = 0;
      const r2 = await sendJsonRequest(server, '/v1/chat/completions', {
        model: 'AcpFamilyCombo',
        stream: false,
        messages: [{ role: 'user', content: 'Turn 2' }]
      });
      expect(r2.status).toBe(200);
      expect(attemptedModels).toEqual(['claude-sonnet-5-5-high']);
    } finally {
      mockPool.shutdownAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('AgyAcpPool tuân thủ đầy đủ 4 chế độ xoay tài khoản (fallback, fixed, least-traffic, round-robin + requestsPerTurn)', async () => {
    const accounts = [
      { key: 'acp-1', email: 'acp1@gmail.com' },
      { key: 'acp-2', email: 'acp2@gmail.com' },
      { key: 'acp-3', email: 'acp3@gmail.com' }
    ];

    let failKey: string | null = null;
    const makePool = () =>
      new AgyAcpPool({
        clientFactory: (opts) =>
          ({
            profileKey: opts.profileKey,
            isRunning: () => true,
            isBusy: () => false,
            getLastActivityAt: () => Date.now(),
            getCachedModels: () => [],
            getCachedTier: () => undefined,
            shutdown: jest.fn(),
            runPrompt: jest.fn(async () => {
              if (failKey && opts.profileKey === failKey) {
                throw Object.assign(new Error('429 quota exceeded'), { status: 429, retryAfterSeconds: 600 });
              }
              return {
                text: `ok:${opts.profileKey}`,
                reasoning: '',
                stopReason: 'end_turn',
                modelId: 'gemini-4-neon-high',
                usage: {
                  inputTokens: 10,
                  outputTokens: 5,
                  cachedReadTokens: 0,
                  cachedWriteTokens: 0,
                  thoughtTokens: 0,
                  totalTokens: 15
                },
                availableModels: []
              };
            })
          } as any)
      });

    // 1. fallback: luôn giữ acp-1 cho tới khi acp-1 bị 429 mới nhảy sang acp-2
    const fallbackPool = makePool();
    const fb1 = await fallbackPool.executeCompletionWithFailover({
      accounts,
      promptBlocks: [{ type: 'text', text: '1' }],
      modelId: 'gemini-4-neon-high',
      rotation: { strategy: 'fallback' }
    });
    const fb2 = await fallbackPool.executeCompletionWithFailover({
      accounts,
      promptBlocks: [{ type: 'text', text: '2' }],
      modelId: 'gemini-4-neon-high',
      rotation: { strategy: 'fallback' }
    });
    expect(fb1.accountKey).toBe('acp-1');
    expect(fb2.accountKey).toBe('acp-1');

    failKey = 'acp-1';
    const fb3 = await fallbackPool.executeCompletionWithFailover({
      accounts,
      promptBlocks: [{ type: 'text', text: '3' }],
      modelId: 'gemini-4-neon-high',
      rotation: { strategy: 'fallback' }
    });
    expect(fb3.accountKey).toBe('acp-2');
    failKey = null;

    // 2. fixed: luôn chọn đúng activeAccountKey (acp-2) bất kể thứ tự mảng
    const fixedPool = makePool();
    for (let i = 0; i < 3; i++) {
      const fx = await fixedPool.executeCompletionWithFailover({
        accounts,
        promptBlocks: [{ type: 'text', text: `fx-${i}` }],
        modelId: 'gemini-4-neon-high',
        rotation: { strategy: 'fixed', activeAccountKey: 'acp-2' }
      });
      expect(fx.accountKey).toBe('acp-2');
    }

    // 3. least-traffic: chọn tài khoản có tổng token ít nhất (hòa token thì chọn lâu chưa dùng nhất)
    const ltPool = makePool();
    const lt1 = await ltPool.executeCompletionWithFailover({
      accounts,
      promptBlocks: [{ type: 'text', text: 'lt-1' }],
      modelId: 'gemini-4-neon-high',
      rotation: {
        strategy: 'least-traffic',
        tokensByAccount: { 'acp-1': 5000, 'acp-2': 1000, 'acp-3': 1000 },
        lastUsedByAccount: { 'acp-2': 2000, 'acp-3': 1000 }
      }
    });
    expect(lt1.accountKey).toBe('acp-3');

    // 4. round-robin + requestsPerTurn = 2: giữ nguyên acp-1 đủ 2 lượt rồi mới xoay sang acp-2
    const rrPool = makePool();
    const rrSeq: string[] = [];
    for (let i = 0; i < 4; i++) {
      const rr = await rrPool.executeCompletionWithFailover({
        accounts: accounts.slice(0, 2),
        promptBlocks: [{ type: 'text', text: `rr-${i}` }],
        modelId: 'gemini-4-neon-high',
        rotation: { strategy: 'round-robin', requestsPerTurn: 2, tokensPerTurn: 50000 }
      });
      rrSeq.push(rr.accountKey);
    }
    expect(rrSeq).toEqual(['acp-1', 'acp-1', 'acp-2', 'acp-2']);

    // 5. fixed: khi activeAccountKey (acp-2) lỗi 429 hoặc đang cooldown -> TUYỆT ĐỐI không failover sang acp-1 hay acp-3
    failKey = 'acp-2';
    const strictFixedPool = makePool();
    await expect(
      strictFixedPool.executeCompletionWithFailover({
        accounts,
        promptBlocks: [{ type: 'text', text: 'strict-fixed-err' }],
        modelId: 'gemini-4-neon-high',
        rotation: { strategy: 'fixed', activeAccountKey: 'acp-2' }
      })
    ).rejects.toMatchObject({ status: 429 });
    // Thử gọi lại lần nữa khi acp-2 đang cooldown -> vẫn báo 429, không nhảy sang acp-1/acp-3
    failKey = null;
    await expect(
      strictFixedPool.executeCompletionWithFailover({
        accounts,
        promptBlocks: [{ type: 'text', text: 'strict-fixed-cd' }],
        modelId: 'gemini-4-neon-high',
        rotation: { strategy: 'fixed', activeAccountKey: 'acp-2' }
      })
    ).rejects.toMatchObject({ status: 429 });
  });
});
