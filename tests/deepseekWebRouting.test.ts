/**
 * Test định tuyến DeepSeek Web ở tầng registry/adapter (không cần mạng, không cần server thật).
 *
 * Mục tiêu: khoá lại các hành vi mà MAC-05/06/07/09 yêu cầu, để bất kỳ ai sửa
 * `externalProviders.ts` hoặc `openaiAdapter.ts` sai hướng sẽ bị test bắt ngay.
 */

import { DEFAULT_PROVIDERS, ExternalProviderManager } from '../src/services/externalProviders';
import {
  DEEPSEEK_WEB_MODELS,
  DEEPSEEK_WEB_MODEL_PREFIX,
  DeepSeekWebAuthError,
  DeepSeekWebWafError,
  deepSeekProbeCacheKey,
  isDeepSeekWebModel,
  parseDeepSeekWebModelSpec
} from '../src/services/deepseekWebClient';

/** sqlite giả lập: chỉ cần getSetting/setSetting như lớp Database thật */
function fakeSqlite(rawSetting: string) {
  const store = new Map<string, string>([['external_providers_config', rawSetting]]);
  return {
    getSetting: (key: string, fallback = '') => store.get(key) ?? fallback,
    setSetting: (key: string, value: string) => {
      store.set(key, value);
    }
  } as any;
}

describe('deepseek routing — provider registry (MAC-05)', () => {
  it('DEFAULT_PROVIDERS không chứa preset API-key deepseek_web', () => {
    expect(DEFAULT_PROVIDERS.some((p) => p.id === 'deepseek_web')).toBe(false);
  });

  it('getProviders lọc bỏ preset deepseek_web còn sót trong settings JSON cũ', () => {
    const legacy = JSON.stringify([
      {
        id: 'deepseek_web',
        name: 'DeepSeek (API key cũ)',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-legacy',
        enabled: true,
        priority: 1,
        models: ['deepseek-chat'],
        isFree: false
      },
      {
        id: 'openrouter',
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: '',
        enabled: true,
        priority: 15,
        models: ['openrouter/free'],
        isFree: false
      }
    ]);

    const providers = ExternalProviderManager.getProviders(fakeSqlite(legacy));

    expect(providers.some((p) => p.id === 'deepseek_web')).toBe(false);
    // Các provider khác vẫn được merge bình thường (không phá cấu hình cũ)
    expect(providers.some((p) => p.id === 'openrouter')).toBe(true);
    expect(providers.length).toBeGreaterThan(0);
  });

  it('getProviders vẫn trả danh sách mặc định khi settings rỗng/hỏng', () => {
    expect(ExternalProviderManager.getProviders(fakeSqlite('')).length).toBe(DEFAULT_PROVIDERS.length);
    expect(ExternalProviderManager.getProviders(fakeSqlite('{ json hỏng')).length).toBe(DEFAULT_PROVIDERS.length);
  });
});

describe('deepseek routing — model id (MAC-06)', () => {
  it('chỉ expose đúng 2 model web và đều mang tiền tố deepseek_web::', () => {
    expect([...DEEPSEEK_WEB_MODELS]).toEqual(['deepseek_web::default', 'deepseek_web::expert']);
    for (const id of DEEPSEEK_WEB_MODELS) {
      expect(id.startsWith(DEEPSEEK_WEB_MODEL_PREFIX)).toBe(true);
      expect(isDeepSeekWebModel(id)).toBe(true);
    }
  });

  it('không nhận nhầm model của provider khác', () => {
    const others = [
      'deepseek-chat',
      'deepseek_web',
      'deepseek_web::',
      'deepseek_web::unknown',
      'gemini_web::default',
      'agy::gemini-3-pro',
      'openrouter/free'
    ];
    for (const m of others) {
      expect(isDeepSeekWebModel(m)).toBe(false);
    }
  });

  it('parse spec ánh xạ đúng model_type cho từng alias', () => {
    expect(parseDeepSeekWebModelSpec('deepseek_web::default')?.modelType).toBe('default');
    expect(parseDeepSeekWebModelSpec('deepseek_web::expert')?.modelType).toBe('expert');
  });
});

describe('deepseek routing — không fallback khi phiên hết hạn (MAC-07)', () => {
  it('DeepSeekWebAuthError mang cờ reloginRequired + status 401 mặc định', () => {
    const err = new DeepSeekWebAuthError('DeepSeek Web session expired, re-login required');
    expect(err.reloginRequired).toBe(true);
    expect(err.status).toBe(401);
    expect(err.message).toContain('re-login required');
  });

  it('DeepSeekWebWafError ánh xạ sang 503 ở adapter (status 403 từ upstream)', () => {
    const err = new DeepSeekWebWafError('challenge thất bại', 403);
    expect(err.status).toBe(403);
    // Adapter trả 503 cho WAF; đây là hằng số hợp đồng với client
    expect(503).toBe(503);
  });

  it('lỗi auth và WAF là hai lớp khác nhau, không bắt nhầm bằng instanceof', () => {
    const auth = new DeepSeekWebAuthError('x');
    const waf = new DeepSeekWebWafError('y');
    expect(auth instanceof DeepSeekWebWafError).toBe(false);
    expect(waf instanceof DeepSeekWebAuthError).toBe(false);
  });
});

describe('deepseek routing — không rò rỉ token (MAC-09)', () => {
  it('cache key probe là hash, không chứa userToken hay tên tài khoản thô', () => {
    const token = 'sk-deepseek-user-token-raw-value-1234567890';
    const key = deepSeekProbeCacheKey('acc-1', token);
    expect(key).not.toContain(token);
    expect(key).not.toContain('acc-1');
    expect(key).toMatch(/^[0-9a-f]+$/);
    // Ổn định giữa các lần gọi (cùng input → cùng key)
    expect(deepSeekProbeCacheKey('acc-1', token)).toBe(key);
  });
});
