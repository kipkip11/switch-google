import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import {
  AgyAcpClient,
  buildAcpPromptBlocksFromOpenAIMessages,
  parseAcpToolCallsFromText,
  parseQuotaResetSeconds,
  getAcpModelFamily,
  classifyAcpError,
  resolveAcpModelId
} from '../src/services/agyAcpClient';

interface MockAcpChild extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  killed: boolean;
  kill: jest.Mock;
  sentMessages: any[];
}

function createMockAcpChild(onRpc: (msg: any, child: MockAcpChild) => void): MockAcpChild {
  const child = new EventEmitter() as MockAcpChild;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.sentMessages = [];
  child.kill = jest.fn(() => {
    child.killed = true;
    process.nextTick(() => child.emit('close', 0));
    return true;
  });

  let inBuf = '';
  child.stdin.on('data', (chunk: Buffer | string) => {
    inBuf += chunk.toString();
    const lines = inBuf.split('\n');
    inBuf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      child.sentMessages.push(msg);
      onRpc(msg, child);
    }
  });

  return child;
}

describe('AgyAcpClient (Persistent JSON-RPC stdio — Kiến trúc T3 Code)', () => {
  test('buildAcpPromptBlocksFromOpenAIMessages hỗ trợ text, system instructions và ảnh base64', () => {
    expect(buildAcpPromptBlocksFromOpenAIMessages([{ role: 'user', content: 'Xin chào' }])).toEqual([
      { type: 'text', text: 'Xin chào' }
    ]);

    const blocks = buildAcpPromptBlocksFromOpenAIMessages([
      { role: 'system', content: 'Trả lời ngắn gọn.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Ảnh này có gì?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA1111' } }
        ]
      }
    ]);

    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      type: 'text',
      text: '[System Instructions]\nTrả lời ngắn gọn.\n\nUSER: Ảnh này có gì?'
    });
    expect(blocks[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: 'AAAA1111'
    });
  });

  test('resolveAcpModelId khớp chính xác model và hậu tố effort', () => {
    const models = [
      { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
      { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
      { modelId: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' }
    ];

    expect(resolveAcpModelId('gemini-4-neon', 'medium', models)).toBe('gemini-4-neon-medium');
    expect(resolveAcpModelId('gemini-4-neon', undefined, models)).toBe('gemini-4-neon-high');
    expect(resolveAcpModelId('claude-sonnet-5-5-high', undefined, models)).toBe('claude-sonnet-5-5-high');
    expect(resolveAcpModelId('claude-sonnet-5-5', undefined, models)).toBe('claude-sonnet-5-5-high');
  });

  test('classifyAcpError phân loại đúng status HTTP (401/429/403/504/502)', () => {
    expect(classifyAcpError('Please sign in first').status).toBe(401);
    expect(classifyAcpError('RESOURCE_EXHAUSTED: quota exceeded').status).toBe(429);
    expect(classifyAcpError('403 PERMISSION_DENIED: TOS_VIOLATION').status).toBe(403);
    expect(classifyAcpError('Request timed out').status).toBe(504);
    expect(classifyAcpError('Internal backend failure').status).toBe(502);
  });

  test('giữ tiến trình ACP ấm qua nhiều lượt (spawn 1 lần), stream text + thinking và tự từ chối permission request', async () => {
    let spawnCount = 0;
    let sessionCounter = 0;
    let lastChild: MockAcpChild | null = null;

    const spawnMock = jest.fn(() => {
      spawnCount += 1;
      lastChild = createMockAcpChild((msg, child) => {
        if (msg.method === 'initialize') {
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: 1,
                agentInfo: { name: 'Antigravity ACP Server', version: '1.5.24' }
              }
            })}\n`
          );
        } else if (msg.method === 'session/new') {
          sessionCounter += 1;
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                sessionId: `sess-${sessionCounter}`,
                models: {
                  currentModelId: 'gemini-4-neon-high',
                  availableModels: [
                    { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                    { modelId: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' }
                  ]
                },
                _meta: { antigravity: { tier: { name: 'Google AI Pro', id: 'g1-pro-tier' } } }
              }
            })}\n`
          );
        } else if (msg.method === 'session/set_model') {
          child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`);
        } else if (msg.method === 'session/prompt') {
          const sid = msg.params.sessionId;
          // Giả lập server hỏi quyền chạy tool -> client phải tự hủy an toàn để không thực thi lệnh trên máy
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: 999,
              method: 'session/request_permission',
              params: { sessionId: sid, tool: 'run_command' }
            })}\n`
          );
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: sid,
                update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Suy luận...' } }
              }
            })}\n`
          );
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: sid,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Trả lời #${sessionCounter}` } }
              }
            })}\n`
          );
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: { inputTokens: 100, outputTokens: 25, thoughtTokens: 10, totalTokens: 125 }
              }
            })}\n`
          );
        } else if (msg.method === 'session/close') {
          child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`);
        }
      });
      return lastChild as any;
    });

    const client = new AgyAcpClient({
      profileKey: 'acp-test',
      binaryPath: '/fake/agy',
      spawnFn: spawnMock as any,
      idleTimeoutMs: 0
    });

    const deltas: string[] = [];
    const thoughts: string[] = [];

    const res1 = await client.runPrompt({
      promptBlocks: [{ type: 'text', text: 'Turn 1' }],
      modelId: 'claude-sonnet-5-5-high',
      onTextDelta: (d) => deltas.push(d),
      onReasoningDelta: (r) => thoughts.push(r)
    });

    const res2 = await client.runPrompt({
      promptBlocks: [{ type: 'text', text: 'Turn 2' }],
      modelId: 'gemini-4-neon-high'
    });

    expect(spawnCount).toBe(1);
    expect(res1.text).toBe('Trả lời #1');
    expect(res1.reasoning).toBe('Suy luận...');
    expect(res1.modelId).toBe('claude-sonnet-5-5-high');
    expect(res1.tier?.name).toBe('Google AI Pro');
    expect(res1.usage.totalTokens).toBe(125);
    expect(deltas).toEqual(['Trả lời #1']);
    expect(thoughts).toEqual(['Suy luận...']);

    expect(res2.text).toBe('Trả lời #2');
    expect(res2.modelId).toBe('gemini-4-neon-high');

    // Xác minh client đã trả lời cancelled cho session/request_permission
    const permReply = lastChild!.sentMessages.find((m) => m.id === 999);
    expect(permReply).toEqual({
      jsonrpc: '2.0',
      id: 999,
      result: { outcome: { outcome: 'cancelled' } }
    });

    client.shutdown();
  });

  test('gửi session/cancel khi client ngắt kết nối (AbortSignal) và tự khởi động lại nếu tiến trình con crash', async () => {
    let spawnCount = 0;
    let activeChild: MockAcpChild | null = null;

    const spawnMock = jest.fn(() => {
      spawnCount += 1;
      activeChild = createMockAcpChild((msg, child) => {
        if (msg.method === 'initialize') {
          child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`);
        } else if (msg.method === 'session/new') {
          child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: `s-${spawnCount}` } })}\n`);
        } else if (msg.method === 'session/prompt') {
          if (spawnCount === 1) {
            // Chờ session/cancel ở lần 1
            return;
          }
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: msg.params.sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered OK' } }
              }
            })}\n`
          );
          child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })}\n`);
        } else if (msg.method === 'session/cancel') {
          // Phản hồi kết thúc prompt bị hủy
          const promptMsg = child.sentMessages.find((m) => m.method === 'session/prompt');
          if (promptMsg) {
            child.stdout.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: promptMsg.id, result: { stopReason: 'cancelled' } })}\n`
            );
          }
        } else if (msg.method === 'session/close') {
          child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`);
        }
      });
      return activeChild as any;
    });

    const client = new AgyAcpClient({
      profileKey: 'acp-abort-test',
      binaryPath: '/fake/agy',
      spawnFn: spawnMock as any,
      idleTimeoutMs: 0
    });

    const ac = new AbortController();
    const p1 = client.runPrompt({
      promptBlocks: [{ type: 'text', text: 'Long task' }],
      signal: ac.signal
    });

    setTimeout(() => ac.abort(), 30);
    await expect(p1).rejects.toMatchObject({ status: 499 });

    const cancelNotif = activeChild!.sentMessages.find((m) => m.method === 'session/cancel');
    expect(cancelNotif).toBeDefined();

    // Giả lập tiến trình con bị crash đột ngột
    activeChild!.emit('close', 137);

    // Lượt tiếp theo phải tự respawn sạch và thành công
    const res2 = await client.runPrompt({
      promptBlocks: [{ type: 'text', text: 'Retry after crash' }]
    });
    expect(spawnCount).toBe(2);
    expect(res2.text).toBe('Recovered OK');

    client.shutdown();
  });

  test('buildAcpPromptBlocksFromOpenAIMessages encodes 40 OpenAI tools, multi-turn tool_calls, and tool results', () => {
    const tools = Array.from({ length: 40 }, (_, i) => ({
      type: 'function',
      function: {
        name: `tool_${i + 1}`,
        description: `Tool number ${i + 1} description`,
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Query parameter' }
          },
          required: ['query']
        }
      }
    }));

    const blocks = buildAcpPromptBlocksFromOpenAIMessages(
      [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: 'Run tool_1' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'tool_1', arguments: '{"query":"abc"}' } }]
        },
        { role: 'tool', tool_call_id: 'call_1', name: 'tool_1', content: '{"ok":true}' }
      ],
      { tools, toolChoice: 'auto' }
    );

    const promptText = (blocks[0] as any).text;
    expect(promptText).toContain('[External OpenAI Tool-Calling Protocol]');
    expect(promptText).toContain('Available external tools (40):');
    expect(promptText).toContain('"name":"tool_40"');
    expect(promptText).toContain('TOOL_RESULT (name=tool_1, id=call_1): {"ok":true}');
    expect(promptText).toContain('<sg_tool_calls>');
  });

  test('parseAcpToolCallsFromText extracts valid OpenAI tool_calls, strips tags, and falls back cleanly on plain text', () => {
    const allowed = [
      { type: 'function', function: { name: 'read_file' } },
      { type: 'function', function: { name: 'run_cmd' } }
    ];

    expect(parseAcpToolCallsFromText('Hello world', allowed)).toEqual({
      content: 'Hello world',
      toolCalls: []
    });

    const raw =
      'Let me inspect.\n<sg_tool_calls>```json\n[{"name":"read_file","arguments":{"path":"README.md"}},{"name":"run_cmd","arguments":{"cmd":"ls"}}]\n```</sg_tool_calls>';
    const parsed = parseAcpToolCallsFromText(raw, allowed);
    expect(parsed.content).toBe('Let me inspect.');
    expect(parsed.toolCalls).toHaveLength(2);
    expect(parsed.toolCalls[0].function).toEqual({
      name: 'read_file',
      arguments: '{"path":"README.md"}'
    });
    expect(parsed.toolCalls[1].function).toEqual({
      name: 'run_cmd',
      arguments: '{"cmd":"ls"}'
    });

    const pure = parseAcpToolCallsFromText('<sg_tool_calls>[{"name":"read_file","arguments":{"path":"a.ts"}}]</sg_tool_calls>', allowed);
    expect(pure.content).toBeNull();
    expect(pure.toolCalls).toHaveLength(1);

    expect(
      parseAcpToolCallsFromText('<sg_tool_calls>[{"name":"unknown_tool","arguments":{}}]</sg_tool_calls>', allowed).toolCalls
    ).toHaveLength(0);
    expect(parseAcpToolCallsFromText('<sg_tool_calls>{broken json</sg_tool_calls>', allowed).toolCalls).toHaveLength(0);
  });

  test('spawns agy acp with windowsHide:true and converts absolute appDataDir/geminiDir to relative names', async () => {
    let capturedArgs: string[] = [];
    let capturedOpts: any = null;

    const spawnMock = jest.fn((_bin: string, args: string[], opts: any) => {
      capturedArgs = args;
      capturedOpts = opts;
      return createMockAcpChild((msg, child) => {
        if (msg.method === 'initialize') {
          child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } })}\n`);
        }
      }) as any;
    });

    const client = new AgyAcpClient({
      profileKey: 'acp-win-iso',
      binaryPath: 'C:\\Users\\demo\\.local\\bin\\agy.exe',
      appDataDir: '/tmp/sg-iso-test/.gemini/antigravity-cli',
      geminiDir: '/tmp/sg-iso-test/.gemini',
      spawnFn: spawnMock as any,
      idleTimeoutMs: 0
    });

    await client.ensureReady();
    expect(capturedOpts?.windowsHide).toBe(true);
    const appDataIdx = capturedArgs.indexOf('--app-data-dir');
    expect(appDataIdx).toBeGreaterThan(-1);
    expect(capturedArgs[appDataIdx + 1]).toBe('antigravity-cli');
    const geminiIdx = capturedArgs.indexOf('--gemini-dir');
    expect(geminiIdx).toBeGreaterThan(-1);
    expect(capturedArgs[geminiIdx + 1]).toBe('.gemini');

    const authErr = classifyAcpError('Authentication required', -32000);
    expect(authErr.status).toBe(401);
    expect(authErr.message).toContain('agy acp --login');

    client.shutdown();
  });

  test('parseQuotaResetSeconds, getAcpModelFamily, and classifyAcpError extract reset duration on 429', () => {
    expect(parseQuotaResetSeconds('Individual quota reached. Resets in 2h9m31s.')).toBe(2 * 3600 + 9 * 60 + 31);
    expect(parseQuotaResetSeconds('Quota limit reached. reset in 45m')).toBe(45 * 60);
    expect(parseQuotaResetSeconds('Resets in 30s')).toBe(30);
    expect(parseQuotaResetSeconds('No reset info')).toBeUndefined();

    expect(getAcpModelFamily('gemini-4-neon-high')).toBe('gemini');
    expect(getAcpModelFamily('gemini-4-carbon-high')).toBe('gemini');
    expect(getAcpModelFamily('claude-sonnet-5-5-high')).toBe('claude');
    expect(getAcpModelFamily('claude-opus-5-5-high')).toBe('claude');

    const quotaErr = classifyAcpError('Individual quota reached. Please upgrade your subscription. Resets in 2h9m31s.');
    expect(quotaErr.status).toBe(429);
    expect(quotaErr.retryAfterSeconds).toBe(7771);
  });
});
