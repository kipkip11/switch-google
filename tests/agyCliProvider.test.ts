import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseAgyModelSpec,
  formatMessagesForAgyPrompt,
  parseAgyStreamJsonLine,
  checkAgyCliStatus,
  runAgyCliCompletion,
  clearAgyStatusCacheForTesting
} from '../src/services/agyCliProvider';
import { ProfileStorage } from '../src/auth/storage';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';
import { ExternalProviderManager } from '../src/services/externalProviders';
import { createOpenAiRouter, clearRoutingCachesForTesting } from '../src/server/openaiAdapter';

function createMockChildProcess() {
  const child: any = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = jest.fn(() => {
    child.killed = true;
    return true;
  });
  return child;
}

function requestRaw(
  server: http.Server,
  method: string,
  urlPath: string,
  body?: any
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: any }> {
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
          let parsed: any = null;
          try {
            parsed = JSON.parse(chunks);
          } catch (_) {}
          resolve({ status: res.statusCode || 0, headers: res.headers, text: chunks, json: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Antigravity CLI Provider (agy) & Hybrid Routing', () => {
  beforeEach(() => {
    clearAgyStatusCacheForTesting();
    clearRoutingCachesForTesting();
  });

  test('parseAgyModelSpec extracts provider prefix, model name, and optional effort suffix', () => {
    expect(parseAgyModelSpec('agy::gemini-4-neon')).toEqual({
      isAgy: true,
      model: 'gemini-4-neon',
      effort: undefined,
      rawSpec: 'agy::gemini-4-neon'
    });
    expect(parseAgyModelSpec('agy::gemini-4-neon-high')).toEqual({
      isAgy: true,
      model: 'gemini-4-neon',
      effort: 'high',
      rawSpec: 'agy::gemini-4-neon-high'
    });
    expect(parseAgyModelSpec('agy_cli::claude-sonnet-5-5-xhigh')).toEqual({
      isAgy: true,
      model: 'claude-sonnet-5-5',
      effort: 'xhigh',
      rawSpec: 'agy_cli::claude-sonnet-5-5-xhigh'
    });
    expect(parseAgyModelSpec('gemini-4-neon-high').isAgy).toBe(false);
    expect(parseAgyModelSpec('openrouter::deepseek/deepseek-r1').isAgy).toBe(false);
  });

  test('formatMessagesForAgyPrompt formats single and multi-turn messages cleanly', () => {
    expect(formatMessagesForAgyPrompt([{ role: 'user', content: 'Xin chào' }])).toBe('Xin chào');

    const formatted = formatMessagesForAgyPrompt([
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: '1+1?' },
      { role: 'assistant', content: '2' },
      { role: 'user', content: 'And 2+2?' }
    ]);
    expect(formatted).toContain('[System Instructions]\nBe concise.');
    expect(formatted).toContain('USER: 1+1?');
    expect(formatted).toContain('ASSISTANT: 2');
    expect(formatted).toContain('USER: And 2+2?');
  });

  test('parseAgyStreamJsonLine parses delta, thinking, result usage, and error events', () => {
    expect(
      parseAgyStreamJsonLine(JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } }))
    ).toEqual({ textDelta: 'Hello ' });

    expect(
      parseAgyStreamJsonLine(JSON.stringify({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Let me think' } }))
    ).toEqual({ reasoningDelta: 'Let me think' });

    const resEvt = parseAgyStreamJsonLine(
      JSON.stringify({
        type: 'result',
        result: 'Hello world',
        usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 }
      })
    );
    expect(resEvt).toEqual({
      isResult: true,
      finalText: 'Hello world',
      usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 }
    });

    expect(parseAgyStreamJsonLine(JSON.stringify({ type: 'error', error: { message: 'Quota exceeded' } }))).toEqual({
      errorMessage: 'Quota exceeded'
    });
  });

  test('parseAgyStreamJsonLine parses agy >= 1.5 stream-json event schema', () => {
    expect(
      parseAgyStreamJsonLine(
        JSON.stringify({
          event: 'step_update',
          step_update: { step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'OK' }
        })
      )
    ).toEqual({ textDelta: 'OK' });

    // DONE chỉ chứa usage (text_delta cuối không phải delta nội dung)
    const doneEvt = parseAgyStreamJsonLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: '\n',
          usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 }
        }
      })
    );
    expect(doneEvt?.textDelta).toBeUndefined();
    expect(doneEvt?.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });

    expect(
      parseAgyStreamJsonLine(
        JSON.stringify({
          event: 'result',
          result: { status: 'SUCCESS', response: 'OK\n', usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 } }
        })
      )
    ).toEqual({
      isResult: true,
      finalText: 'OK\n',
      usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 }
    });

    expect(
      parseAgyStreamJsonLine(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: { message: 'quota hit' } } }))
    ).toMatchObject({ isResult: true, errorMessage: 'quota hit' });
  });

  test('checkAgyCliStatus distinguishes missing binary, unauthenticated, and signed-in CLI', async () => {
    const missing = await checkAgyCliStatus({ binaryPath: null });
    expect(missing.installed).toBe(false);
    expect(missing.authenticated).toBe(false);

    const unauth = await checkAgyCliStatus({
      binaryPath: '/mock/agy',
      execFileFn: ((_bin: any, _args: any, _opts: any, cb: any) => {
        cb(new Error('exit 1'), '', 'Error: Please sign in to view available models.');
      }) as any
    });
    expect(unauth.installed).toBe(true);
    expect(unauth.authenticated).toBe(false);
    expect(unauth.message).toContain('chưa đăng nhập');

    const ready = await checkAgyCliStatus({
      binaryPath: '/mock/agy',
      execFileFn: ((_bin: any, _args: any, _opts: any, cb: any) => {
        cb(null, 'Available models:\n  gemini-4-neon\n  claude-sonnet-5-5\n', '');
      }) as any
    });
    expect(ready.installed).toBe(true);
    expect(ready.authenticated).toBe(true);
    expect(ready.models).toEqual(['gemini-4-neon', 'claude-sonnet-5-5']);
    expect(ready.qualifiedModels).toEqual(['agy::gemini-4-neon', 'agy::claude-sonnet-5-5']);
  });

  test('runAgyCliCompletion passes prompt as --print=<prompt> after flags and parses agy 1.5 events', async () => {
    let capturedArgs: string[] = [];
    let stdinWritten = '';
    const result = await runAgyCliCompletion({
      prompt: 'Reply with exactly the word: OK',
      model: 'gemini-4-neon',
      effort: 'high',
      binaryPath: '/mock/agy',
      spawnFn: ((_bin: string, args: string[]) => {
        capturedArgs = args;
        const child = createMockChildProcess();
        child.stdin.on('data', (c: Buffer) => (stdinWritten += c.toString()));
        setImmediate(() => {
          child.stdout.write(
            `${JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'OK' } })}\n`
          );
          child.stdout.write(
            `${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'OK\n', usage: { input_tokens: 9, output_tokens: 3, total_tokens: 12 } } })}\n`
          );
          child.stdout.end();
          child.emit('close', 0);
        });
        return child;
      }) as any
    });

    expect(capturedArgs).toEqual([
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      '--model',
      'gemini-4-neon',
      '--effort',
      'high',
      '--print=Reply with exactly the word: OK'
    ]);
    expect(stdinWritten).toBe('');
    expect(result.text).toBe('OK\n');
    expect(result.usage).toEqual({ promptTokens: 9, completionTokens: 3, totalTokens: 12 });
  });

  test('runAgyCliCompletion streams NDJSON deltas without duplicating final result and handles auth errors', async () => {
    const deltas: string[] = [];
    const reasonings: string[] = [];

    const result = await runAgyCliCompletion({
      prompt: 'Say hi',
      model: 'gemini-4-neon',
      effort: 'high',
      binaryPath: '/mock/agy',
      onTextDelta: (d) => deltas.push(d),
      onReasoningDelta: (r) => reasonings.push(r),
      spawnFn: (() => {
        const child = createMockChildProcess();
        setImmediate(() => {
          child.stdout.write(`${JSON.stringify({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Checking...' } })}\n`);
          child.stdout.write(`${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi ' } })}\n`);
          child.stdout.write(`${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'there!' } })}\n`);
          child.stdout.write(`${JSON.stringify({ type: 'result', result: 'Hi there!', usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } })}\n`);
          child.stdout.end();
          child.emit('close', 0);
        });
        return child;
      }) as any
    });

    expect(reasonings).toEqual(['Checking...']);
    expect(deltas).toEqual(['Hi ', 'there!']);
    expect(result.text).toBe('Hi there!');
    expect(result.reasoning).toBe('Checking...');
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });

    // Unauthenticated CLI should reject with HTTP 401
    await expect(
      runAgyCliCompletion({
        prompt: 'Say hi',
        model: 'gemini-4-neon',
        binaryPath: '/mock/agy',
        spawnFn: (() => {
          const child = createMockChildProcess();
          setImmediate(() => {
            child.stderr.write('Error: Please sign in to continue.\n');
            child.emit('close', 1);
          });
          return child;
        }) as any
      })
    ).rejects.toMatchObject({ status: 401 });
  });

  describe('Hybrid Routing Integration in OpenAI Adapter', () => {
    let tmpDir: string;
    let storage: ProfileStorage;
    let manager: ProfileManager;
    let rotator: AccountRotator;
    let server: http.Server;
    let agyCalls: Array<{ model: string; effort?: string; prompt: string }>;
    let agyShouldFailAuth = false;
    let agyCustomResponseText: string | null = null;
    const originalFetch = global.fetch;

    beforeEach(async () => {
      agyCalls = [];
      agyShouldFailAuth = false;
      agyCustomResponseText = null;
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-agy-hybrid-'));
      storage = new ProfileStorage(tmpDir);
      manager = new ProfileManager(storage);
      rotator = new AccountRotator(manager);

      const mockAgyRunner = async (opts: any) => {
        agyCalls.push({ model: opts.model, effort: opts.effort, prompt: opts.prompt });
        if (agyShouldFailAuth) {
          const err: any = new Error('Antigravity CLI (agy) chưa đăng nhập');
          err.status = 401;
          throw err;
        }
        const replyText = agyCustomResponseText ?? 'Hello from agy CLI!';
        opts.onReasoningDelta?.('Plan...');
        opts.onTextDelta?.(replyText);
        return {
          text: replyText,
          reasoning: 'Plan...',
          usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
          model: opts.model
        };
      };

      const app = express();
      app.use(express.json({ limit: '10mb' }));
      app.use('/v1', createOpenAiRouter(manager, rotator, 1909, { agyRunner: mockAgyRunner as any }));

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

    test('routes chat without tools through official agy CLI (non-stream & SSE stream) under Strict Safe Mode', async () => {
      const nonStream = await requestRaw(server, 'POST', '/v1/chat/completions', {
        model: 'agy::gemini-4-neon-high',
        stream: false,
        messages: [{ role: 'user', content: 'Giải thích ngắn về Docker' }]
      });

      expect(nonStream.status).toBe(200);
      expect(nonStream.headers['x-route-mode']).toBe('agy-cli');
      expect(nonStream.headers['x-account-used']).toBe('agy-cli-official');
      expect(nonStream.json.choices[0].message.content).toBe('Hello from agy CLI!');
      expect(nonStream.json.choices[0].message.reasoning_content).toBe('Plan...');
      expect(agyCalls[0]).toMatchObject({ model: 'gemini-4-neon', effort: 'high' });

      const streamed = await requestRaw(server, 'POST', '/v1/chat/completions', {
        model: 'agy::claude-sonnet-5-5',
        stream: true,
        messages: [{ role: 'user', content: 'Stream test' }]
      });

      expect(streamed.status).toBe(200);
      expect(streamed.headers['x-route-mode']).toBe('agy-cli');
      expect(streamed.text).toContain('"reasoning_content":"Plan..."');
      expect(streamed.text).toContain('"content":"Hello from agy CLI!"');
      expect(streamed.text).toContain('data: [DONE]');
    });

    test('Tool Bridge: executes agy:: models directly with OpenAI tools (both non-stream & SSE stream) and returns valid tool_calls', async () => {
      agyCustomResponseText =
        '<sg_tool_calls>[{"name":"read_file","arguments":{"path":"README.md"}}]</sg_tool_calls>';

      const combo = manager.createCombo(
        'AcpOnlyCombo',
        'fallback',
        ['agy::claude-opus-5-5-high', 'agy::gemini-4-neon-high'],
        { strictOfficialOnly: true, stickyPinning: true }
      );
      manager.setSystemActiveCombo(combo.id, true);

      const tools40 = [
        { type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } },
        ...Array.from({ length: 39 }, (_, i) => ({
          type: 'function',
          function: { name: `extra_tool_${i + 1}`, parameters: { type: 'object', properties: {} } }
        }))
      ];

      // 1. Non-stream with 40 OpenAI tools
      const resp = await requestRaw(server, 'POST', '/v1/chat/completions', {
        model: 'AcpOnlyCombo',
        stream: false,
        messages: [{ role: 'user', content: 'Read README.md' }],
        tools: tools40
      });

      expect(resp.status).toBe(200);
      expect(agyCalls).toHaveLength(1);
      expect(agyCalls[0].model).toBe('claude-opus-5-5');
      expect(agyCalls[0].effort).toBe('high');
      expect(agyCalls[0].prompt).toContain('Available external tools (40):');
      expect(resp.json.choices[0].finish_reason).toBe('tool_calls');
      expect(resp.json.choices[0].message.content).toBeNull();
      expect(resp.json.choices[0].message.tool_calls[0].function).toEqual({
        name: 'read_file',
        arguments: '{"path":"README.md"}'
      });

      // 2. SSE streaming with 40 OpenAI tools (must emit tool_calls delta and NOT leak raw <sg_tool_calls> tag)
      const streamed = await requestRaw(server, 'POST', '/v1/chat/completions', {
        model: 'AcpOnlyCombo',
        stream: true,
        messages: [{ role: 'user', content: 'Read README.md' }],
        tools: tools40
      });

      expect(streamed.status).toBe(200);
      expect(streamed.text).not.toContain('<sg_tool_calls>');
      expect(streamed.text).toContain('"reasoning_content":"Plan..."');
      expect(streamed.text).toContain('"name":"read_file"');
      expect(streamed.text).toContain('"finish_reason":"tool_calls"');
      expect(streamed.text).toContain('data: [DONE]');
    });

    test('fails over from agy:: to External Provider when ACP fails with tools (0% CloudCode leak)', async () => {
      agyShouldFailAuth = true;
      const sqlite = storage.getSqlite();
      manager.addDirectTokenProfile('oauth-user', 'u@example.com', 'fake-tok', 'fake-ref', Date.now() + 3600_000);
      ExternalProviderManager.saveProviders(sqlite, [
        {
          id: 'openrouter',
          name: 'OpenRouter',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: 'sk-or-test',
          enabled: true,
          priority: 1,
          models: ['deepseek/deepseek-r1'],
          isFree: false
        }
      ]);

      const combo = manager.createCombo(
        'HybridCombo',
        'fallback',
        ['agy::gemini-4-neon', 'openrouter::deepseek/deepseek-r1'],
        { strictOfficialOnly: true, stickyPinning: true }
      );
      manager.setSystemActiveCombo(combo.id, true);

      const calledUrls: string[] = [];
      global.fetch = jest.fn(async (url: any) => {
        calledUrls.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'chatcmpl-ext',
            object: 'chat.completion',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }]
                },
                finish_reason: 'tool_calls'
              }
            ],
            usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 }
          })
        } as any;
      }) as any;

      const resp = await requestRaw(server, 'POST', '/v1/chat/completions', {
        model: 'HybridCombo',
        messages: [{ role: 'user', content: 'Read README.md' }],
        tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }]
      });

      expect(resp.status).toBe(200);
      expect(agyCalls).toHaveLength(1);
      expect(calledUrls.some((u) => u.includes('openrouter.ai'))).toBe(true);
      expect(calledUrls.some((u) => u.includes('daily-cloudcode-pa.googleapis.com'))).toBe(false);
      expect(resp.json.choices[0].message.tool_calls[0].function.name).toBe('read_file');
    });

    test('fails over cleanly to Official API Key when agy CLI is not signed in (401)', async () => {
      agyShouldFailAuth = true;
      manager.addApiKeyProfile('official-key', 'AIzaFakeOfficialKey', 'official@example.com');

      const combo = manager.createCombo(
        'AgyPlusOfficial',
        'fallback',
        ['agy::gemini-4-neon', 'google_official::gemini-2.5-pro'],
        { strictOfficialOnly: true, stickyPinning: true }
      );
      manager.setSystemActiveCombo(combo.id, true);

      global.fetch = jest.fn(async (url: any) => {
        expect(String(url)).toContain('generativelanguage.googleapis.com');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { role: 'model', parts: [{ text: 'Fallback Official OK' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
          })
        } as any;
      }) as any;

      const resp = await requestRaw(server, 'POST', '/v1/chat/completions', {
        model: 'AgyPlusOfficial',
        messages: [{ role: 'user', content: 'Hello' }]
      });

      expect(resp.status).toBe(200);
      expect(agyCalls).toHaveLength(1);
      expect(resp.headers['x-route-mode']).toBe('google-official-api');
      expect(resp.json.choices[0].message.content).toBe('Fallback Official OK');
    });
  });
});
