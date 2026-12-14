import fs from 'fs';
import path from 'path';
import os from 'os';
import { ProfileStorage, GoogleProfile } from '../src/auth/storage';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';
import { quotaTracker } from '../src/services/quotaTracker';
import {
  computeNextProbeAt,
  resolvePortTransport,
  POLICY_PROBE_BACKOFF_MS
} from '../src/services/portHealth';

function makeProfile(overrides: Partial<GoogleProfile> & { name: string }): GoogleProfile {
  return {
    email: `${overrides.name}@gmail.com`,
    type: 'oauth',
    tokens: { access_token: `tok-${overrides.name}`, refresh_token: `ref-${overrides.name}` },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides
  } as GoogleProfile;
}

describe('portHealth pure helpers', () => {
  test('computeNextProbeAt uses progressive backoff 6h → 24h → 72h → 7d', () => {
    const now = 1_000_000;
    expect(computeNextProbeAt(now, 0) - now).toBe(POLICY_PROBE_BACKOFF_MS[0]);
    expect(computeNextProbeAt(now, 1) - now).toBe(POLICY_PROBE_BACKOFF_MS[1]);
    expect(computeNextProbeAt(now, 2) - now).toBe(POLICY_PROBE_BACKOFF_MS[2]);
    expect(computeNextProbeAt(now, 3) - now).toBe(POLICY_PROBE_BACKOFF_MS[3]);
    expect(computeNextProbeAt(now, 99) - now).toBe(POLICY_PROBE_BACKOFF_MS[3]);
  });

  test('resolvePortTransport keeps primary when healthy and switches to fallback when blocked', () => {
    const primary = makeProfile({
      name: 'primary',
      isBlockedAntigravity: true,
      blockType: 'policy',
      fallbackProfile: 'fb-key'
    });
    const fallback = makeProfile({ name: 'fb-key', type: 'api_key', apiKey: 'k-123', tokens: {} });
    const all = { primary, 'fb-key': fallback };

    // Healthy primary
    const healthyPrimary = makeProfile({ name: 'primary' });
    expect(
      resolvePortTransport(healthyPrimary, { primary: healthyPrimary, 'fb-key': fallback })
    ).toMatchObject({ effectiveProfile: 'primary', viaFallback: false, transport: 'cloudcode' });

    // Blocked primary with valid api_key fallback
    expect(resolvePortTransport(primary, all)).toMatchObject({
      logicalProfile: 'primary',
      effectiveProfile: 'fb-key',
      viaFallback: true,
      transport: 'api_key'
    });

    // No fallback configured
    const primaryNoFb = makeProfile({ name: 'primary', isBlockedAntigravity: true, blockType: 'policy' });
    const noFallback = resolvePortTransport(primaryNoFb, { primary: primaryNoFb });
    expect(noFallback.viaFallback).toBe(false);
    expect(noFallback.fallbackReason).toMatch(/Chưa cấu hình/);

    // Fallback disabled
    expect(
      resolvePortTransport(primary, all, { isDisabled: (n) => n === 'fb-key' })
    ).toMatchObject({ viaFallback: false });
    expect(
      resolvePortTransport(primary, all, { isDisabled: (n) => n === 'fb-key' }).fallbackReason
    ).toMatch(/rút cáp/);

    // Fallback itself blocked
    const blockedFallback = makeProfile({ name: 'fb-key', type: 'api_key', isBlockedAntigravity: true, blockType: 'policy' });
    expect(
      resolvePortTransport(primary, { primary, 'fb-key': blockedFallback }).viaFallback
    ).toBe(false);

    // Fallback missing / invalid type / web without cookies
    expect(resolvePortTransport({ ...primary, fallbackProfile: 'ghost' }, all).viaFallback).toBe(false);
    const dsFallback = makeProfile({ name: 'ds', type: 'deepseek_web_session' });
    expect(resolvePortTransport({ ...primary, fallbackProfile: 'ds' }, { primary, ds: dsFallback }).viaFallback).toBe(false);
    const emptyWeb = makeProfile({ name: 'web', type: 'web_session', cookies: '', tokens: {} });
    expect(resolvePortTransport({ ...primary, fallbackProfile: 'web' }, { primary, web: emptyWeb }).viaFallback).toBe(false);
    const goodWeb = makeProfile({ name: 'web', type: 'web_session', cookies: '__Secure-1PSID=x', tokens: {} });
    expect(resolvePortTransport({ ...primary, fallbackProfile: 'web' }, { primary, web: goodWeb })).toMatchObject({
      viaFallback: true,
      transport: 'web_session',
      effectiveProfile: 'web'
    });
  });
});

describe('PortHealth integration with AccountRotator', () => {
  let tempDir: string;
  let storage: ProfileStorage;
  let manager: ProfileManager;
  let rotator: AccountRotator;

  beforeEach(() => {
    quotaTracker.clearAll();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-porthealth-test-'));
    storage = new ProfileStorage(tempDir);
    manager = new ProfileManager(storage);
    rotator = new AccountRotator(manager);

    manager.addDirectTokenProfile('primary', 'primary@gmail.com', 'access-primary', 'refresh-primary');
    manager.addApiKeyProfile('key-backup', 'AIza-test-key', 'key@gmail.com');
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('policy block records health metadata and routes through linked api_key fallback', async () => {
    manager.setFallbackProfile('primary', 'key-backup');
    rotator.setStrategy('fallback');

    // Ban primary policy block
    rotator.markPolicyBlocked('primary', 'TOS_VIOLATION');
    const raw = manager.getRawProfile('primary')!;
    expect(raw.blockType).toBe('policy');
    expect(raw.blockReason).toContain('TOS_VIOLATION');
    expect(raw.blockedAt).toBeGreaterThan(0);
    expect(raw.nextProbeAt).toBeGreaterThan(Date.now() + 5 * 60 * 60 * 1000);

    // Port vẫn khả dụng thông qua transport dự phòng
    const avail = await rotator.getAvailableAccounts();
    expect(avail).toContain('primary');
    expect(avail).toContain('key-backup');

    const creds = await rotator.getNextAccount([], { allowedTypes: ['token'] });
    expect(creds.profile).toBe('primary');
    expect(creds.type).toBe('api_key');
    expect(creds.apiKey).toBe('AIza-test-key');

    const health = rotator.getPortHealth('primary')!;
    expect(health).toMatchObject({
      blocked: true,
      viaFallback: true,
      effectiveProfile: 'key-backup',
      transport: 'api_key'
    });

    const portStatus = rotator.getPortStatuses().find((p) => p.profile === 'primary')!;
    expect(portStatus.isUsingFallback).toBe(true);
    expect(portStatus.effectiveProfile).toBe('key-backup');
    expect(portStatus.linkStatus).toBe('up');
  });

  test('executeWithFailover retries same logical port through fallback after first-time policy block', async () => {
    manager.setFallbackProfile('primary', 'key-backup');
    manager.setActiveProfile('primary');
    rotator.setStrategy('fixed');

    const triedTypes: string[] = [];
    const triedProfiles: string[] = [];
    const { result, accountUsed } = await rotator.executeWithFailover(async (creds) => {
      triedProfiles.push(creds.profile);
      triedTypes.push(String(creds.type));
      if (creds.type === 'token') {
        const err: any = new Error('403 TOS_VIOLATION: violation of Terms of Service');
        err.status = 403;
        throw err;
      }
      return `ok:${creds.apiKey}`;
    });

    expect(result).toBe('ok:AIza-test-key');
    expect(accountUsed).toBe('primary');
    expect(triedProfiles).toEqual(['primary', 'primary']);
    expect(triedTypes).toEqual(['token', 'api_key']);
    expect(manager.getRawProfile('primary')!.blockType).toBe('policy');
  });

  test('fixed strict pinned port still works through its fallback transport', async () => {
    manager.setFallbackProfile('primary', 'key-backup');
    manager.setActiveProfile('primary');
    rotator.setRotationConfig({ strategy: 'fixed', fixedFallbackPolicy: 'strict' });
    rotator.markPolicyBlocked('primary', 'service disabled');

    const creds = await rotator.getNextAccount([], { allowedTypes: ['token', 'api_key'] });
    expect(creds.profile).toBe('primary');
    expect(creds.type).toBe('api_key');
  });

  test('background policy probe recovers account on OK and increments backoff on continued block', async () => {
    rotator.markPolicyBlocked('primary', 'TOS_VIOLATION');
    // Đưa nextProbeAt về quá khứ để probe chạy ngay
    manager.setBlockedAntigravity('primary', true, undefined, 'policy', {
      reason: 'TOS_VIOLATION',
      nextProbeAt: Date.now() - 1000,
      probeCount: 0
    });

    // Probe thất bại -> tăng probeCount + backoff
    const healthSpy = jest.spyOn(manager, 'checkAntigravityHealth').mockResolvedValue({
      ok: false,
      status: 403,
      message: '403 TOS_VIOLATION'
    });
    const failRes = await rotator.probeBlockedAccounts();
    expect(failRes.probed).toContain('primary');
    expect(failRes.recovered).not.toContain('primary');
    const afterFail = manager.getRawProfile('primary')!;
    expect(afterFail.probeCount).toBe(1);
    expect(afterFail.nextProbeAt).toBeGreaterThan(Date.now() + 20 * 60 * 60 * 1000);

    // Probe thành công -> tự động mở khóa
    healthSpy.mockResolvedValue({ ok: true, status: 200 });
    manager.setBlockedAntigravity('primary', true, undefined, 'policy', {
      reason: 'TOS_VIOLATION',
      nextProbeAt: Date.now() - 1000,
      probeCount: 1
    });
    const okRes = await rotator.probeBlockedAccounts();
    expect(okRes.recovered).toContain('primary');
    const afterOk = manager.getRawProfile('primary')!;
    expect(afterOk.isBlockedAntigravity).toBe(false);
    expect(afterOk.blockType).toBeUndefined();
    expect(afterOk.blockReason).toBeUndefined();
    expect(afterOk.probeCount).toBeUndefined();
    healthSpy.mockRestore();
  });

  test('markAppealed records timestamp and schedules 24h probe; setFallbackProfile validates targets', () => {
    rotator.markPolicyBlocked('primary', 'TOS_VIOLATION');
    const appealed = manager.markAppealed('primary')!;
    expect(appealed.appealSubmittedAt).toBeGreaterThan(0);
    expect(appealed.nextProbeAt).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000);
    // Policy block vẫn giữ nguyên
    expect(appealed.isBlockedAntigravity).toBe(true);
    expect(appealed.blockType).toBe('policy');

    expect(() => manager.setFallbackProfile('primary', 'primary')).toThrow(/trùng/);
    expect(() => manager.setFallbackProfile('primary', 'ghost')).toThrow(/không tồn tại/);

    // Loại profile không hỗ trợ làm fallback
    storage.getSqlite().saveProfile({
      name: 'acp-fb',
      email: 'acp@gmail.com',
      type: 'agy_acp',
      tokens: { access_token: 'agy_acp_managed' },
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    storage.invalidateCache();
    expect(() => manager.setFallbackProfile('primary', 'acp-fb')).toThrow(/không thể dùng làm transport dự phòng/);

    // Gỡ fallback
    manager.setFallbackProfile('primary', 'key-backup');
    expect(manager.getRawProfile('primary')!.fallbackProfile).toBe('key-backup');
    manager.setFallbackProfile('primary', null);
    expect(manager.getRawProfile('primary')!.fallbackProfile).toBeUndefined();
  });
});
