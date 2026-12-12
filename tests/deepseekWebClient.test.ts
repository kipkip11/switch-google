import crypto from 'crypto';
import {
  buildDeepSeekHeaders,
  buildDeepSeekPowHeader,
  clearDeepSeekProbeCache,
  createDeepSeekSseState,
  deepSeekProbeCacheKey,
  generateContentDeepSeekWeb,
  getCachedDeepSeekProbe,
  isDeepSeekWebModel,
  keccak256,
  normalizeDeepSeekCookie,
  parseDeepSeekSseChunk,
  parseDeepSeekWebModelSpec,
  setCachedDeepSeekProbe,
  solveDeepSeekPow,
  unwrapDeepSeekUserToken,
} from '../src/services/deepseekWebClient';

// Giá trị tham chiếu lấy từ pycryptodome (keccak 0x01) — KHÔNG copy từ Node sha3.
const KECCAK_VECTORS: Array<[string, string]> = [
  ['', 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470'],
  ['abc', '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45'],
  ['The quick brown fox jumps over the lazy dog', '4d741b6f1eb29cb2a9b9911c82f56fa8d73b04959d3d9d222895df6c0b28aa15'],
  ['a'.repeat(135), '34367dc248bbd832f4e3e69dfaac2f92638bd0bbd18f2912ba4ef454919cf446'],
  ['a'.repeat(136), 'a6c4d403279fe3e0af03729caada8374b5ca54d8065329a3ebcaeb4b60aa386e'],
  ['a'.repeat(300), '5b7e0e47a96f32a88b4f14ca177982790807c40e1a105742ba0fc1babe1ef826'],
];

describe('deepseekWebClient.keccak256', () => {
  it('khớp toàn bộ vector tham chiếu keccak-256 (padding 0x01)', () => {
    for (const [input, expected] of KECCAK_VECTORS) {
      expect(keccak256(input)).toBe(expected);
    }
  });

  it('khác SHA3-256 của Node (chứng minh không dùng sha3-256)', () => {
    for (const size of [0, 1, 135, 136, 300]) {
      const input = 'z'.repeat(size);
      const sha3 = crypto.createHash('sha3-256').update(input).digest('hex');
      expect(keccak256(input)).not.toBe(sha3);
    }
  });

  it('ổn định qua nhiều lần gọi (state không bị rò rỉ giữa các lần băm)', () => {
    const first = keccak256('a'.repeat(300));
    keccak256('x');
    expect(keccak256('a'.repeat(300))).toBe(first);
  });
});

describe('deepseekWebClient.solveDeepSeekPow', () => {
  const salt = 'sg_salt_1';
  const expireAt = 1735000000000;
  const answer = 4242;
  const challenge = 'd098adb559f86cf287851e72ef26e7b855816e1e3da43cacb331d9912329981b';

  it('tìm ra answer đúng để thoả Keccak256(salt_expire_answer) === challenge', () => {
    expect(keccak256(`${salt}_${expireAt}_${answer}`)).toBe(challenge);
    expect(solveDeepSeekPow(salt, expireAt, challenge, 5000)).toBe(answer);
  });

  it('ném lỗi khi difficulty không đủ lớn để chứa answer', () => {
    expect(() => solveDeepSeekPow(salt, expireAt, challenge, 100)).toThrow(/PoW/);
  });

  it('ném lỗi khi challenge rỗng', () => {
    expect(() => solveDeepSeekPow(salt, expireAt, '', 10)).toThrow();
  });
});

describe('deepseekWebClient token & header', () => {
  it('unwrap userToken dạng JSON localStorage', () => {
    expect(unwrapDeepSeekUserToken('{"value":"abc.def.ghi","__version":"0"}')).toBe('abc.def.ghi');
    expect(unwrapDeepSeekUserToken('"raw-token"')).toBe('raw-token');
    expect(unwrapDeepSeekUserToken('  raw-token  ')).toBe('raw-token');
    expect(unwrapDeepSeekUserToken('')).toBe('');
    expect(unwrapDeepSeekUserToken(undefined)).toBe('');
    // Wrapper JSON nhưng không có value dùng được = token khách chưa đăng nhập -> phải rỗng
    expect(unwrapDeepSeekUserToken('{"__version":"0"}')).toBe('');
    expect(unwrapDeepSeekUserToken('{"value":null,"__version":"0"}')).toBe('');
    expect(unwrapDeepSeekUserToken('{"value":""}')).toBe('');
  });

  it('chuẩn hoá cookie từ string / object / mảng CDP', () => {
    expect(normalizeDeepSeekCookie('a=1; b=2')).toBe('a=1; b=2');
    expect(normalizeDeepSeekCookie({ a: '1', b: '2' })).toBe('a=1; b=2');
    expect(normalizeDeepSeekCookie([{ name: 'a', value: '1' }, { name: 'b', value: '2' }])).toBe('a=1; b=2');
    expect(normalizeDeepSeekCookie('')).toBe('');
  });

  it('tạo header Bearer + x-client-* + Cookie', () => {
    const headers = buildDeepSeekHeaders({
      userToken: '{"value":"tok-123","__version":"0"}',
      cookies: 'ds_session_id=xyz; intercom-id=abc',
    });
    expect(headers.Authorization).toBe('Bearer tok-123');
    expect(headers.Cookie).toBe('ds_session_id=xyz; intercom-id=abc');
    expect(headers['x-client-platform']).toBe('web');
    expect(headers['x-client-version']).toBeTruthy();
    expect(headers['x-client-locale']).toBe('vi-VN');
    expect(headers['x-client-timezone-offset']).toMatch(/^-?\d+$/);
    expect(headers['User-Agent']).toContain('Mozilla/5.0');
  });

  it('không gửi header Cookie khi không có cookie', () => {
    const headers = buildDeepSeekHeaders({ userToken: 'tok', cookies: '' });
    expect(headers.Cookie).toBeUndefined();
  });
});

describe('deepseekWebClient.buildDeepSeekPowHeader', () => {
  it('base64 payload đúng thứ tự khoá và chứa answer đã giải', () => {
    const challenge = {
      algorithm: 'DeepSeekHashV1',
      challenge: 'd098adb559f86cf287851e72ef26e7b855816e1e3da43cacb331d9912329981b',
      salt: 'sg_salt_1',
      expireAt: 1735000000000,
      difficulty: 5000,
      signature: 'sig-abc',
      targetPath: '/api/v0/chat/completion',
    };
    const raw = Buffer.from(buildDeepSeekPowHeader(challenge), 'base64').toString('utf8');
    expect(Object.keys(JSON.parse(raw))).toEqual([
      'algorithm',
      'challenge',
      'salt',
      'answer',
      'signature',
      'target_path',
    ]);
    const parsed = JSON.parse(raw);
    expect(parsed.answer).toBe(4242);
    expect(parsed.target_path).toBe('/api/v0/chat/completion');
    expect(parsed.algorithm).toBe('DeepSeekHashV1');
  });
});

function sse(...events: any[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

const SNAPSHOT = {
  v: {
    response: {
      message_id: 2,
      fragments: [
        { id: 1, type: 'THINK', content: '' },
        { id: 2, type: 'RESPONSE', content: '' },
      ],
    },
  },
};

describe('deepseekWebClient.parseDeepSeekSseChunk', () => {
  it('ghép snapshot + THINK/RESPONSE delta + BATCH FINISHED', () => {
    const state = createDeepSeekSseState();
    let result = parseDeepSeekSseChunk(
      state,
      sse(
        SNAPSHOT,
        { p: 'response/fragments/-2/content', o: 'APPEND', v: 'Suy nghĩ ' },
        { p: 'response/fragments/-2/content', o: 'APPEND', v: 'kỹ' },
        { p: 'response/fragments/-1/content', o: 'APPEND', v: 'Xin chào' },
        { v: ' thế giới' },
        { p: 'response', o: 'BATCH', v: [{ p: 'response/status', v: 'FINISHED' }, { p: 'accumulated_token_usage', v: 18 }] }
      )
    );

    expect(result.content).toBe('Xin chào thế giới');
    expect(result.thinking).toBe('Suy nghĩ kỹ');
    expect(result.contentDelta).toBe('Xin chào thế giới');
    expect(result.finished).toBe(true);
    expect(result.usage.completionTokens).toBe(18);
  });

  it('không nhân đôi text khi event bị cắt giữa 2 chunk mạng', () => {
    const stream = sse(
      SNAPSHOT,
      { p: 'response/fragments/-1/content', o: 'APPEND', v: 'Dòng một. ' },
      { p: 'response/fragments/-1/content', o: 'APPEND', v: 'Dòng hai.' },
      { p: 'response/status', v: 'FINISHED' }
    );

    for (const cut of [1, 7, 40, 61, 87, 123]) {
      const state = createDeepSeekSseState();
      const deltas: string[] = [];
      const collect = (chunk: string) => {
        const parsed = parseDeepSeekSseChunk(state, chunk);
        if (parsed.contentDelta) deltas.push(parsed.contentDelta);
        return parsed;
      };
      let index = 0;
      while (index < stream.length) {
        collect(stream.slice(index, index + cut));
        index += cut;
      }
      const final = parseDeepSeekSseChunk(state, '');
      expect(deltas.join('')).toBe('Dòng một. Dòng hai.');
      expect(final.content).toBe('Dòng một. Dòng hai.');
      expect(final.finished).toBe(true);
    }
  });

  it('mỗi ký tự một chunk vẫn giữ nguyên nội dung', () => {
    const stream = sse(
      SNAPSHOT,
      { p: 'response/fragments/-1/content', o: 'APPEND', v: 'α-β-γ' },
      { p: 'response/status', v: 'FINISHED' }
    );
    const state = createDeepSeekSseState();
    for (const char of stream) parseDeepSeekSseChunk(state, char);
    const final = parseDeepSeekSseChunk(state, '');
    expect(final.content).toBe('α-β-γ');
    expect(final.finished).toBe(true);
  });

  it('chỉ có THINK: promotion đúng, content rỗng', () => {
    const state = createDeepSeekSseState();
    const result = parseDeepSeekSseChunk(
      state,
      sse(
        { v: { response: { fragments: [{ id: 1, type: 'THINK', content: '' }] } } },
        { v: 'đang nghĩ' },
        { v: ' tiếp' }
      )
    );
    expect(result.content).toBe('');
    expect(result.thinking).toBe('đang nghĩ tiếp');
    expect(result.contentDelta).toBe('');
  });

  it('patch chỉ có content (không có fragments) vẫn ghép đúng', () => {
    const state = createDeepSeekSseState();
    const result = parseDeepSeekSseChunk(
      state,
      sse({ p: 'response/content', o: 'APPEND', v: 'Xin chào' }, { p: 'response/content', o: 'APPEND', v: ' bạn' })
    );
    expect(result.content).toBe('Xin chào bạn');
  });

  it('bỏ qua comment heartbeat, event hỏng và nhận [DONE]', () => {
    const state = createDeepSeekSseState();
    const result = parseDeepSeekSseChunk(
      state,
      `: keep-alive\n\ndata: {không-phải-json}\n\ndata: ${JSON.stringify(SNAPSHOT)}\n\ndata: [DONE]\n\n`
    );
    expect(result.finished).toBe(true);
    expect(result.content).toBe('');
    expect(result.eventCount).toBe(1);
  });

  it('delta rỗng không sinh contentDelta', () => {
    const state = createDeepSeekSseState();
    parseDeepSeekSseChunk(state, sse(SNAPSHOT));
    const result = parseDeepSeekSseChunk(state, sse({ p: 'response/fragments/-1/content', o: 'APPEND', v: '' }));
    expect(result.contentDelta).toBe('');
  });
});

describe('deepseekWebClient model spec', () => {
  it('map alias sang model_type + thinking/search', () => {
    expect(parseDeepSeekWebModelSpec('deepseek_web::default')).toMatchObject({
      modelType: 'default',
      thinkingEnabled: false,
      searchEnabled: true,
    });
    expect(parseDeepSeekWebModelSpec('deepseek_web::expert')).toMatchObject({
      modelType: 'expert',
      thinkingEnabled: true,
      searchEnabled: false,
    });
    expect(parseDeepSeekWebModelSpec('deepseek-chat')?.modelType).toBe('default');
    expect(parseDeepSeekWebModelSpec('deepseek-reasoner')?.modelType).toBe('expert');
  });

  it('expert luôn tắt search kể cả khi override bật', () => {
    const spec = parseDeepSeekWebModelSpec('deepseek_web::expert', { searchEnabled: true });
    expect(spec?.searchEnabled).toBe(false);
  });

  it('override thinkingEnabled được tôn trọng với model default', () => {
    expect(parseDeepSeekWebModelSpec('deepseek_web::default', { thinkingEnabled: true })?.thinkingEnabled).toBe(true);
  });

  it('trả null với model ngoài phạm vi', () => {
    expect(parseDeepSeekWebModelSpec('gpt-4o-mini')).toBeNull();
    expect(parseDeepSeekWebModelSpec('')).toBeNull();
    expect(isDeepSeekWebModel('deepseek_web::expert')).toBe(true);
    expect(isDeepSeekWebModel('gpt-4o')).toBe(false);
  });
});

describe('deepseekWebClient probe cache', () => {
  afterEach(() => clearDeepSeekProbeCache());

  it('khoá cache ổn định và unwrap token trước khi băm', () => {
    const a = deepSeekProbeCacheKey('acc-1', '{"value":"tok","__version":"0"}');
    const b = deepSeekProbeCacheKey('acc-1', 'tok');
    const c = deepSeekProbeCacheKey('acc-2', 'tok');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toHaveLength(24);
  });

  it('hết hạn sau TTL 5 phút', () => {
    const key = 'k1';
    const now = 1_700_000_000_000;
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
    setCachedDeepSeekProbe(key, { alive: true, latencyMs: 120, checkedAt: now, difficulty: 144000 });
    expect(getCachedDeepSeekProbe(key)?.alive).toBe(true);
    spy.mockReturnValue(now + 5 * 60 * 1000 + 1);
    expect(getCachedDeepSeekProbe(key)).toBeNull();
    spy.mockRestore();
  });

  it('xoá cache khi clearDeepSeekProbeCache', () => {
    const now = Date.now();
    setCachedDeepSeekProbe('k2', { alive: true, latencyMs: 10, checkedAt: now });
    clearDeepSeekProbeCache('k2');
    expect(getCachedDeepSeekProbe('k2')).toBeNull();
  });
});

describe('deepseekWebClient.generateContentDeepSeekWeb — usage gửi SAU khi FINISHED', () => {
  const SALT = 'salt-test';
  const EXPIRE_AT = 1_700_000_600;
  const ANSWER = 5;
  const CHALLENGE = keccak256(`${SALT}_${EXPIRE_AT}_${ANSWER}`);
  const originalFetch = (global as any).fetch;

  const jsonResponse = (payload: any): any => ({
    ok: true,
    status: 200,
    headers: new Map(),
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  });

  const sseResponse = (chunks: string[], gapMs = 25): any => {
    const enc = new TextEncoder();
    let i = 0;
    const stream = new ReadableStream({
      start(controller) {
        const push = () => {
          if (i >= chunks.length) {
            controller.close();
            return;
          }
          controller.enqueue(enc.encode(chunks[i++]));
          setTimeout(push, gapMs);
        };
        push();
      },
    });
    return { ok: true, status: 200, body: stream, headers: new Map(), text: async () => '' };
  };

  afterEach(() => {
    (global as any).fetch = originalFetch;
  });

  it('gom đủ content + token usage dù status FINISHED đến TRƯỚC event usage', async () => {
    (global as any).fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('chat_session/create')) {
        return jsonResponse({ code: 0, data: { biz_data: { chat_session: { id: 'sess-1' } } } });
      }
      if (u.includes('create_pow_challenge')) {
        return jsonResponse({
          code: 0,
          data: {
            biz_data: {
              challenge: {
                algorithm: 'DeepSeekHashV1',
                challenge: CHALLENGE,
                salt: SALT,
                expire_at: EXPIRE_AT,
                difficulty: ANSWER,
                signature: 'sig',
                target_path: '/api/v0/chat/completion',
              },
            },
          },
        });
      }
      if (u.includes('/api/v0/chat/completion')) {
        return sseResponse([
          'data: {"v":{"response":{"status":"WIP","fragments":[{"type":"RESPONSE","content":""}]}}}\n\n',
          'data: {"v":"Chào "}\n\n',
          'data: {"v":"bạn"}\n\n',
          'data: {"p":"response/status","o":"SET","v":"FINISHED"}\n\n',
          'data: {"p":"accumulated_token_usage","o":"SET","v":5}\n\n',
          'data: {"p":"prompt_token_usage","o":"SET","v":9}\n\n',
        ]);
      }
      throw new Error('URL không mong đợi: ' + u);
    });

    const res = await generateContentDeepSeekWeb({
      credential: { userToken: 'tok-real-shape', cookies: 'ds_session_id=abc', baseUrl: 'http://stub.local' } as any,
      model: 'deepseek_web::default',
      prompt: 'Xin chào',
      timeoutMs: 10000,
    });

    expect(res.content).toBe('Chào bạn');
    expect(res.finished).toBe(true);
    // Điểm mấu chốt: usage phải lấy từ server, không được rơi về ước lượng
    expect(res.usage.promptTokens).toBe(9);
    expect(res.usage.completionTokens).toBe(5);
    expect(res.usage.estimated).toBe(false);
  });
});
