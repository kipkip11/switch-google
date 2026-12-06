import { diagnoseComboModel } from '../src/server/api';
import { ExternalProviderManager } from '../src/services/externalProviders';

function createMockSqlite() {
  const store = new Map<string, string>();
  return {
    getSetting: (k: string, def: string) => (store.has(k) ? store.get(k)! : def),
    setSetting: (k: string, v: string) => store.set(k, v)
  };
}

describe('Combo Model Diagnostics (Antigravity ACP, Google Official, External Providers)', () => {
  test('nhận diện agy::* và agy_acp::* là route agy_acp hợp lệ thay vì provider_disabled khi có binary agy', () => {
    const sqlite = createMockSqlite();

    const diagDefault = diagnoseComboModel('agy::gemini-4-neon-high', {
      sqlite,
      hasOfficialApiKey: false,
      hasAgyCli: true,
      agyAcpAccountsCount: 0
    });
    expect(diagDefault.route).toBe('agy_acp');
    expect(diagDefault.safeOfficial).toBe(true);
    expect(diagDefault.ready).toBe(true);
    expect(diagDefault.resolvedModel).toBe('gemini-4-neon-high');

    const diagMulti = diagnoseComboModel('agy_acp::claude-sonnet-5-5-high', {
      sqlite,
      hasOfficialApiKey: false,
      hasAgyCli: true,
      agyAcpAccountsCount: 2
    });
    expect(diagMulti.route).toBe('agy_acp');
    expect(diagMulti.providerName).toContain('2 cổng T3 Code');
    expect(diagMulti.ready).toBe(true);

    const diagNoBin = diagnoseComboModel('agy::gemini-4-neon-high', {
      sqlite,
      hasOfficialApiKey: false,
      hasAgyCli: false,
      agyAcpAccountsCount: 0
    });
    expect(diagNoBin.route).toBe('provider_disabled');
    expect(diagNoBin.providerId).toBe('agy');
    expect(diagNoBin.ready).toBe(false);
  });

  test('phân biệt rõ google_official::* khi thiếu/có Google Official API Key', () => {
    const sqlite = createMockSqlite();

    const diagMissing = diagnoseComboModel('google_official::gemini-2.5-pro', {
      sqlite,
      hasOfficialApiKey: false,
      hasAgyCli: true,
      agyAcpAccountsCount: 0
    });
    expect(diagMissing.route).toBe('provider_disabled');
    expect(diagMissing.providerId).toBe('google_official');
    expect(diagMissing.providerName).toContain('API Key');
    expect(diagMissing.ready).toBe(false);

    const diagReady = diagnoseComboModel('google_official::gemini-2.5-pro', {
      sqlite,
      hasOfficialApiKey: true,
      hasAgyCli: true,
      agyAcpAccountsCount: 0
    });
    expect(diagReady.route).toBe('google_official');
    expect(diagReady.safeOfficial).toBe(true);
    expect(diagReady.ready).toBe(true);
  });

  test('phân biệt rõ external provider đang bật, đang tắt, hoặc thiếu API Key', () => {
    const sqlite = createMockSqlite();
    ExternalProviderManager.updateProvider(sqlite, 'openrouter', {
      enabled: true,
      apiKey: 'sk-or-test-key-123456'
    });
    ExternalProviderManager.updateProvider(sqlite, 'deepseek', {
      enabled: true,
      apiKey: ''
    });

    const diagActive = diagnoseComboModel('openrouter::google/gemma-4-31b-it:free', {
      sqlite,
      hasOfficialApiKey: false,
      hasAgyCli: true,
      agyAcpAccountsCount: 0
    });
    expect(diagActive.route).toBe('external');
    expect(diagActive.providerId).toBe('openrouter');
    expect(diagActive.safeOfficial).toBe(true);
    expect(diagActive.ready).toBe(true);

    const diagMissingKey = diagnoseComboModel('deepseek::deepseek-chat', {
      sqlite,
      hasOfficialApiKey: false,
      hasAgyCli: true,
      agyAcpAccountsCount: 0
    });
    expect(diagMissingKey.route).toBe('provider_disabled');
    expect(diagMissingKey.providerName).toContain('chưa nhập API Key');

    const diagDisabled = diagnoseComboModel('together_ai::meta-llama/Llama-3.3-70B-Instruct-Turbo', {
      sqlite,
      hasOfficialApiKey: false,
      hasAgyCli: true,
      agyAcpAccountsCount: 0
    });
    expect(diagDisabled.route).toBe('provider_disabled');
    expect(diagDisabled.providerName).toContain('đang tắt');

    const diagCloudCode = diagnoseComboModel('gemini-3-flash', {
      sqlite,
      hasOfficialApiKey: false,
      hasAgyCli: true,
      agyAcpAccountsCount: 0
    });
    expect(diagCloudCode.route).toBe('cloudcode_fallback');
    expect(diagCloudCode.ready).toBe(true);
  });
});
