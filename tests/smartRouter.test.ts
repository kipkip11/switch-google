import { SmartRouter } from '../src/services/smartRouter';

describe('SmartRouter v2 — Context-Aware & Latency-Aware Routing', () => {
  beforeEach(() => {
    SmartRouter.clearTraces();
    SmartRouter.clearMetrics();
  });

  test('should keep simple short prompts with 19 tools on Fast Tier (avoid false positive)', () => {
    const fakeTools = Array.from({ length: 19 }, (_, i) => ({ type: 'function', function: { name: `tool_${i}` } }));
    const res = SmartRouter.calculateComplexity(
      [{ role: 'user', content: 'chào bạn, kiểm tra nhanh giúp mình nhé' }],
      fakeTools
    );
    expect(res.isComplex).toBe(false);
    expect(res.score).toBeLessThan(35);
  });

  test('should preserve Smart Tier for short follow-up ("sửa đi") in active code/tool context', () => {
    const messages = [
      { role: 'user', content: 'Phân tích nguyên nhân memory leak trong đoạn code sau:\n```ts\nfunction leak() {}\n```' },
      { role: 'assistant', content: 'Mình tìm thấy nguyên nhân và đã lập kế hoạch sửa.' },
      { role: 'user', content: 'sửa đi' }
    ];
    const res = SmartRouter.calculateComplexity(messages);
    expect(res.isComplex).toBe(true);
    expect(res.score).toBeGreaterThanOrEqual(35);
  });

  test('should prioritize Gemini 4 Neon High over Claude on Smart Tier and Gemini 3 Flash on Fast Tier', () => {
    const pool = ['claude-sonnet-5-5-high', 'gemini-3-flash', 'gemini-4-neon-high', 'gemini-4-hydrogen-high'];

    const smartOrder = SmartRouter.prioritizeModels(pool, true);
    expect(smartOrder[0]).toBe('gemini-4-neon-high');
    expect(smartOrder[1]).toBe('gemini-4-hydrogen-high');

    const fastOrder = SmartRouter.prioritizeModels(pool, false);
    expect(fastOrder[0]).toBe('gemini-3-flash');
  });

  test('should dynamically demote models with consecutive errors or high latency (EWMA)', () => {
    const pool = ['gemini-4-neon-high', 'gemini-4-hydrogen-high'];

    // Simulate gemini-4-neon-high failing twice consecutively
    SmartRouter.recordModelOutcome('gemini-4-neon-high', 5000, false);
    SmartRouter.recordModelOutcome('gemini-4-neon-high', 5000, false);
    SmartRouter.recordModelOutcome('gemini-4-hydrogen-high', 1200, true);

    const smartOrder = SmartRouter.prioritizeModels(pool, true);
    expect(smartOrder[0]).toBe('gemini-4-hydrogen-high');
  });
});
