import fs from 'fs';
import path from 'path';
import os from 'os';
import { ProfileStorage } from '../src/auth/storage';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';
import { quotaTracker } from '../src/services/quotaTracker';

describe('AccountRotator', () => {
  let tempDir: string;
  let storage: ProfileStorage;
  let manager: ProfileManager;
  let rotator: AccountRotator;

  beforeEach(() => {
    quotaTracker.clearAll();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-rotator-test-'));
    storage = new ProfileStorage(tempDir);
    manager = new ProfileManager(storage);
    rotator = new AccountRotator(manager);

    // Setup 3 test accounts
    manager.addDirectTokenProfile('acc1', 'acc1@gmail.com', 'token-1');
    manager.addDirectTokenProfile('acc2', 'acc2@gmail.com', 'token-2');
    manager.addDirectTokenProfile('acc3', 'acc3@gmail.com', 'token-3');
  });

  afterEach(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('should return all 3 accounts in round-robin mode', async () => {
    rotator.setStrategy('round-robin');

    const first = await rotator.getNextAccount();
    const second = await rotator.getNextAccount();
    const third = await rotator.getNextAccount();
    const fourth = await rotator.getNextAccount();

    expect(first.profile).toBe('acc1');
    expect(second.profile).toBe('acc2');
    expect(third.profile).toBe('acc3');
    expect(fourth.profile).toBe('acc1'); // Cycles back
  });

  test('should prioritize first available account in fallback mode', async () => {
    rotator.setStrategy('fallback');

    const first = await rotator.getNextAccount();
    const second = await rotator.getNextAccount();

    expect(first.profile).toBe('acc1');
    expect(second.profile).toBe('acc1');
  });

  test('should skip disabled accounts', async () => {
    rotator.setStrategy('round-robin');
    rotator.toggleProfileDisabled('acc2', true);

    const first = await rotator.getNextAccount();
    const second = await rotator.getNextAccount();
    const third = await rotator.getNextAccount();

    expect(first.profile).toBe('acc1');
    expect(second.profile).toBe('acc3');
    expect(third.profile).toBe('acc1');
  });

  test('should bypass cooling down accounts', async () => {
    rotator.setStrategy('round-robin');
    rotator.markCooldown('acc1', 30); // 30s cooldown

    const next = await rotator.getNextAccount();
    expect(next.profile).toBe('acc2');
  });

  test('should report matrix switch port statuses accurately', () => {
    rotator.markCooldown('acc2', 60);
    rotator.toggleProfileDisabled('acc3', true);

    const ports = rotator.getPortStatuses();
    const googlePorts = ports.filter(p => !p.profile.startsWith('ext:'));
    expect(googlePorts).toHaveLength(3);

    const port1 = ports.find(p => p.profile === 'acc1')!;
    const port2 = ports.find(p => p.profile === 'acc2')!;
    const port3 = ports.find(p => p.profile === 'acc3')!;

    expect(port1.linkStatus).toBe('up');
    expect(port2.linkStatus).toBe('cooldown');
    expect(port2.cooldownRemainingSeconds).toBeGreaterThan(0);
    expect(port3.linkStatus).toBe('down');
    expect(port3.isDisabled).toBe(true);
  });

  test('should clean up rotator state and exclude deleted account', async () => {
    rotator.markCooldown('acc2', 60);
    rotator.toggleProfileDisabled('acc2', true);

    // Delete account from manager
    const deleted = manager.deleteProfile('acc2');
    expect(deleted).toBe(true);

    // Remove from rotator memory
    rotator.removeAccount('acc2');

    const ports = rotator.getPortStatuses();
    const googlePorts = ports.filter(p => !p.profile.startsWith('ext:'));
    expect(googlePorts).toHaveLength(2);
    expect(ports.some(p => p.profile === 'acc2')).toBe(false);

    // Rotating should only cycle between acc1 and acc3
    rotator.setStrategy('round-robin');
    const first = await rotator.getNextAccount();
    const second = await rotator.getNextAccount();
    const third = await rotator.getNextAccount();

    expect(['acc1', 'acc3']).toContain(first.profile);
    expect(['acc1', 'acc3']).toContain(second.profile);
    expect(['acc1', 'acc3']).toContain(third.profile);
    expect(first.profile).not.toBe('acc2');
    expect(second.profile).not.toBe('acc2');
  });

  test('should skip blocked antigravity oauth accounts when healthy accounts exist', async () => {
    const data = storage.load();
    data.profiles['blocked-oauth'] = {
      name: 'blocked-oauth',
      email: 'blocked@gmail.com',
      type: 'oauth',
      isBlockedAntigravity: true,
      tokens: { access_token: 'tok' },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    storage.save(data);

    rotator.setStrategy('round-robin');
    const accs = [
      (await rotator.getNextAccount()).profile,
      (await rotator.getNextAccount()).profile,
      (await rotator.getNextAccount()).profile
    ];
    expect(accs).not.toContain('blocked-oauth');
  });

  test('should upgrade blocked oauth account to web session and remove block flag', () => {
    const data = storage.load();
    data.profiles['blocked-oauth'] = {
      name: 'blocked-oauth',
      email: 'blocked@gmail.com',
      type: 'oauth',
      isBlockedAntigravity: true,
      tokens: { access_token: 'tok' },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    storage.save(data);

    const upgraded = manager.upgradeOauthToWebSession('blocked-oauth', '__Secure-1PSID=xyz', 'blocked@gmail.com');
    expect(upgraded.type).toBe('web_session');
    expect(upgraded.cookies).toBe('__Secure-1PSID=xyz');
    expect(upgraded.isBlockedAntigravity).toBe(false);
  });

  test('should trigger auto-recovery for blocked oauth accounts', async () => {
    const data = storage.load();
    data.profiles['blocked-oauth-2'] = {
      name: 'blocked-oauth-2',
      email: 'blocked2@gmail.com',
      type: 'oauth',
      isBlockedAntigravity: true,
      tokens: { access_token: 'tok' },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    storage.save(data);

    jest.spyOn(rotator, 'triggerAutoUpgradeToWeb').mockImplementation(async () => {});

    const res = await rotator.autoRecoverBlockedAccounts();
    expect(res.triggered).toContain('blocked-oauth-2');
  });

  test('should unban all accounts and clear cooldowns with unbanAllAccounts', () => {
    rotator.markBanned('acc1');
    rotator.markBanned('acc2');
    rotator.markCooldown('acc3', 100);

    let ports = rotator.getPortStatuses();
    expect(ports.find(p => p.profile === 'acc1')!.linkStatus).toBe('banned');
    expect(ports.find(p => p.profile === 'acc2')!.linkStatus).toBe('banned');
    expect(ports.find(p => p.profile === 'acc3')!.linkStatus).toBe('cooldown');

    const result = rotator.unbanAllAccounts();
    expect(result.unbanned).toHaveLength(3);

    ports = rotator.getPortStatuses();
    expect(ports.find(p => p.profile === 'acc1')!.linkStatus).toBe('up');
    expect(ports.find(p => p.profile === 'acc2')!.linkStatus).toBe('up');
    expect(ports.find(p => p.profile === 'acc3')!.linkStatus).toBe('up');
  });

  test('SUBSCRIPTION_REQUIRED error should NOT ban the account', async () => {
    let callCount = 0;
    try {
      await rotator.executeWithFailover(async (creds) => {
        callCount++;
        throw new Error('403 Forbidden: SUBSCRIPTION_REQUIRED');
      });
    } catch (_) {}

    const ports = rotator.getPortStatuses();
    const testedAccount = ports.find(p => p.profile === 'acc1')!;
    // Should NOT be banned
    expect(testedAccount.linkStatus).not.toBe('banned');
    // Should only be in cooldown
    expect(testedAccount.linkStatus).toBe('cooldown');
  });

  test('should fail over to another account when the first account returns 404 even with requestsPerTurn > 1', async () => {
    rotator.setRotationConfig({ strategy: 'round-robin', requestsPerTurn: 100, tokensPerTurn: 50000 });
    const tried: string[] = [];

    const { result, accountUsed } = await rotator.executeWithFailover(async (creds) => {
      tried.push(creds.profile);
      if (tried.length === 1) {
        const err: any = new Error('{"error":{"code":404,"message":"Requested entity was not found.","status":"NOT_FOUND"}}');
        err.status = 404;
        throw err;
      }
      return 'ok-from-second';
    });

    expect(result).toBe('ok-from-second');
    expect(tried).toHaveLength(2);
    expect(accountUsed).toBe(tried[1]);
    // First failing account should be put on cooldown and not stay stuck as currentTurnAccount
    const firstPort = rotator.getPortStatuses().find(p => p.profile === tried[0])!;
    expect(firstPort.linkStatus).toBe('cooldown');
  });

  test('should abort early when 2 different accounts return 404 for the same model', async () => {
    const tried: string[] = [];

    await expect(
      rotator.executeWithFailover(async (creds) => {
        tried.push(creds.profile);
        const err: any = new Error('Requested entity was not found.');
        err.status = 404;
        throw err;
      })
    ).rejects.toThrow('Requested entity was not found.');

    expect(tried).toHaveLength(2);
  });

  test('sanitizeHeaderValue should strip Vietnamese diacritics and non-ASCII characters', async () => {
    const { sanitizeHeaderValue } = await import('../src/server/openaiAdapter');
    expect(sanitizeHeaderValue('OpenRouter.ai (Toàn bộ 200+ models)')).toBe('OpenRouter.ai (Toan bo 200+ models)');
    expect(sanitizeHeaderValue('Đại học Quốc gia 🚀')).toBe('Dai hoc Quoc gia');
    expect(sanitizeHeaderValue('')).toBe('unknown');
  });

  test('Safe Rate-Limit Guard should enforce Soft RPM Cap and Min Pacing per account', async () => {
    rotator.setRotationConfig({
      strategy: 'round-robin',
      requestsPerTurn: 1,
      safeGuardEnabled: true,
      maxRpmPerAccount: 2,
      minPacingSeconds: 10,
      maxConcurrentPerAccount: 1
    });

    rotator.recordRequestDispatch('acc1');
    rotator.recordRequestDispatch('acc1');
    const rpmStatus = rotator.getAccountGuardStatus('acc1');
    expect(rpmStatus.guarded).toBe(true);
    expect(rpmStatus.reason).toBe('rpm');

    // acc1 is over soft RPM, so getAvailableAccounts should route to rested accounts (acc2/acc3)
    const avail = await rotator.getAvailableAccounts();
    expect(avail).not.toContain('acc1');
    expect(avail.length).toBeGreaterThan(0);

    // Pacing check on acc2 after recordSuccess
    rotator.recordSuccess('acc2', 100);
    const pacingStatus = rotator.getAccountGuardStatus('acc2');
    expect(pacingStatus.guarded).toBe(true);
    expect(pacingStatus.reason).toBe('pacing');
  });

  test('Safe Rate-Limit Guard should prevent concurrent requests hitting the same account', async () => {
    rotator.setRotationConfig({
      strategy: 'round-robin',
      requestsPerTurn: 1,
      safeGuardEnabled: true,
      maxRpmPerAccount: 20,
      minPacingSeconds: 0,
      maxConcurrentPerAccount: 1
    });

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });
    const accountsUsed: string[] = [];

    const firstCall = rotator.executeWithFailover(async (creds) => {
      accountsUsed.push(creds.profile);
      await firstGate;
      return 'first';
    });

    // Wait a tick so firstCall is in-flight
    await new Promise((r) => setTimeout(r, 15));

    const secondCall = rotator.executeWithFailover(async (creds) => {
      accountsUsed.push(creds.profile);
      return 'second';
    });

    const secondRes = await secondCall;
    releaseFirst();
    const firstRes = await firstCall;

    expect(firstRes.result).toBe('first');
    expect(secondRes.result).toBe('second');
    expect(firstRes.accountUsed).not.toBe(secondRes.accountUsed);
  });

  test('should NEVER call banned accounts (even when all are banned or after daemon restart) until ban expires', async () => {
    rotator.setStrategy('round-robin');

    // Ban acc1 với thời hạn 1 giờ, ban acc2 bằng lỗi 403 "This service has been disabled in this account."
    rotator.markBanned('acc1', 3600 * 1000);

    const called: string[] = [];
    const { accountUsed } = await rotator.executeWithFailover(async (creds) => {
      called.push(creds.profile);
      if (creds.profile === 'acc2') {
        const err: any = new Error('HTTP 403: This service has been disabled in this account.');
        err.status = 403;
        throw err;
      }
      return 'ok';
    });

    // acc1 bị bỏ qua từ đầu, acc2 báo 403 disabled -> bị ban -> chuyển sang acc3 thành công
    expect(accountUsed).toBe('acc3');
    expect(called).toEqual(['acc2', 'acc3']);

    // Clear cooldown KHÔNG được phép xóa trạng thái ban của acc1 & acc2
    rotator.clearCooldowns();
    const availAfterClear = await rotator.getAvailableAccounts();
    expect(availAfterClear).toEqual(['acc3']);

    // Giả lập daemon restart (tạo AccountRotator mới từ cùng ProfileManager/storage)
    const restartedRotator = new AccountRotator(manager);
    expect(await restartedRotator.getAvailableAccounts()).toEqual(['acc3']);

    // Khi ban nốt acc3 -> KHÔNG ĐƯỢC fallback gọi lại bất kỳ tài khoản bị ban nào
    restartedRotator.markBanned('acc3', 3600 * 1000);
    expect(await restartedRotator.getAvailableAccounts()).toEqual([]);
    await expect(
      restartedRotator.executeWithFailover(async () => 'should-not-run')
    ).rejects.toThrow(/đang bị ban|khóa\/ban/i);

    // Khi thời hạn ban của acc1 hết (bannedUntil ở quá khứ) -> tự động mở lại và chỉ gọi acc1
    manager.setBlockedAntigravity('acc1', true, Date.now() - 1000);
    const availAfterExpiry = await restartedRotator.getAvailableAccounts();
    expect(availAfterExpiry).toEqual(['acc1']);
    const nextAfterExpiry = await restartedRotator.getNextAccount();
    expect(nextAfterExpiry.profile).toBe('acc1');
  });

  test('should NEVER bypass active 429 cooldowns or hard RPM caps when all accounts are throttled', async () => {
    rotator.setRotationConfig({
      strategy: 'round-robin',
      requestsPerTurn: 1,
      safeGuardEnabled: true,
      maxRpmPerAccount: 1,
      minPacingSeconds: 0,
      maxConcurrentPerAccount: 1
    });

    // Put all 3 accounts in active cooldown
    rotator.markCooldown('acc1', 60);
    rotator.markCooldown('acc2', 60);
    rotator.markCooldown('acc3', 60);

    expect(await rotator.getAvailableAccounts()).toEqual([]);
    await expect(rotator.executeWithFailover(async () => 'should-not-run')).rejects.toMatchObject({
      status: 429
    });

    // Clear cooldowns, then hit hard RPM cap on all 3 accounts
    rotator.clearCooldowns();
    rotator.recordRequestDispatch('acc1');
    rotator.recordRequestDispatch('acc2');
    rotator.recordRequestDispatch('acc3');

    expect(await rotator.getAvailableAccounts()).toEqual([]);
    await expect(rotator.executeWithFailover(async () => 'should-not-run')).rejects.toMatchObject({
      status: 429
    });
  });

  test('should lock account on "Verify your account" 403 and long-cooldown on insufficient scopes', async () => {
    rotator.setStrategy('fallback');
    const { accountUsed } = await rotator.executeWithFailover(async (creds) => {
      if (creds.profile === 'acc1') {
        const err: any = new Error('{"error":{"code":403,"message":"Verify your account to continue."}}');
        err.status = 403;
        throw err;
      }
      if (creds.profile === 'acc2') {
        const err: any = new Error('{"error":{"code":403,"message":"Request had insufficient authentication scopes."}}');
        err.status = 403;
        throw err;
      }
      return 'ok';
    });

    expect(accountUsed).toBe('acc3');
    const ports = rotator.getPortStatuses();
    expect(ports.find((p) => p.profile === 'acc1')!.linkStatus).toBe('banned');
    const acc2Port = ports.find((p) => p.profile === 'acc2')!;
    expect(acc2Port.linkStatus).toBe('cooldown');
    expect(acc2Port.cooldownRemainingSeconds).toBeGreaterThan(3000);
  });

  test('fixed mode strictly pins activeProfile (ignores old turn, never jumps to other ports on error/cooldown/disable, supports web_session)', async () => {
    // 1. Giả lập trước đó đang dùng acc1 ở chế độ round-robin với requestsPerTurn=3
    rotator.setRotationConfig({ strategy: 'round-robin', requestsPerTurn: 3 });
    const pre = await rotator.getNextAccount();
    expect(pre.profile).toBe('acc1');

    // Chuyển sang Cố Định (fixed) và ghim cổng acc2 -> phải bỏ qua turn cũ (acc1), dùng acc2 ngay
    manager.setActiveProfile('acc2');
    rotator.setStrategy('fixed');
    const pinned1 = await rotator.getNextAccount();
    const pinned2 = await rotator.getNextAccount();
    expect(pinned1.profile).toBe('acc2');
    expect(pinned2.profile).toBe('acc2');

    // 2. Nếu acc2 gặp lỗi 429 trong executeWithFailover -> TUYỆT ĐỐI không tự chuyển sang acc1 hay acc3
    const calledAccounts: string[] = [];
    await expect(
      rotator.executeWithFailover(async (creds) => {
        calledAccounts.push(creds.profile);
        const err: any = new Error('429 Too Many Requests');
        err.status = 429;
        throw err;
      })
    ).rejects.toMatchObject({ status: 429 });
    expect(calledAccounts).toEqual(['acc2']);

    // Khi acc2 đang cooldown -> getNextAccount cũng không tự nhảy sang acc1/acc3
    await expect(rotator.getNextAccount()).rejects.toMatchObject({ status: 429 });

    // 3. Rút cáp (disable) cổng acc2 -> lưu bền vững SQLite và không nhảy cổng khác ở chế độ fixed
    rotator.clearCooldowns();
    rotator.toggleProfileDisabled('acc2', true);
    const reloadedRotator = new AccountRotator(manager);
    expect(reloadedRotator.isProfileDisabled('acc2')).toBe(true);
    await expect(reloadedRotator.getNextAccount()).rejects.toMatchObject({ status: 503 });

    // 4. Ghim cố định một cổng web_session -> không bị các cổng direct (oauth/token) che khuất
    storage.getSqlite().saveProfile({
      name: 'web1',
      email: 'web1@gmail.com',
      type: 'web_session',
      cookies: '__Secure-1PSID=fake_cookie_val',
      tokens: { access_token: 'web_session_cookie' },
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    storage.invalidateCache();
    manager.setActiveProfile('web1');
    expect(await reloadedRotator.getAvailableAccounts()).toEqual(['web1']);
    const webPinned = await reloadedRotator.getNextAccount();
    expect(webPinned.profile).toBe('web1');
  });

  test('fallback mode prioritizes activeProfile first and fails over cleanly when it errors', async () => {
    manager.setActiveProfile('acc2');
    rotator.setStrategy('fallback');

    const first = await rotator.getNextAccount();
    expect(first.profile).toBe('acc2');

    const tried: string[] = [];
    const { accountUsed } = await rotator.executeWithFailover(async (creds) => {
      tried.push(creds.profile);
      if (creds.profile === 'acc2') {
        const err: any = new Error('429 rate limited');
        err.status = 429;
        throw err;
      }
      return 'ok';
    });
    expect(tried).toEqual(['acc2', 'acc1']);
    expect(accountUsed).toBe('acc1');
  });

  test('orderPoolPortKeys supports round-robin, requestsPerTurn, least-traffic, fallback, fixed, and sticky preferredAccount', () => {
    const scope = 'ext_model:claude-3-7-sonnet';
    const ports = ['ext:p1', 'ext:p2', 'ext:p3'];

    // 1. round-robin (1 req/turn) xoay đều qua tất cả port chứa model
    rotator.setRotationConfig({ strategy: 'round-robin', requestsPerTurn: 1 });
    expect(rotator.orderPoolPortKeys(scope, ports)[0]).toBe('ext:p1');
    expect(rotator.orderPoolPortKeys(scope, ports)[0]).toBe('ext:p2');
    expect(rotator.orderPoolPortKeys(scope, ports)[0]).toBe('ext:p3');
    expect(rotator.orderPoolPortKeys(scope, ports)[0]).toBe('ext:p1');

    // 2. Lưu lượt (requestsPerTurn = 2) giữ nguyên 1 port đủ 2 lượt trước khi xoay
    rotator.resetTurnState();
    rotator.setRotationConfig({ strategy: 'round-robin', requestsPerTurn: 2, tokensPerTurn: 50000 });
    const turn1 = rotator.orderPoolPortKeys('ext_model:gpt-4o', ports);
    expect(turn1[0]).toBe('ext:p1');
    rotator.recordPoolPortSuccess('ext_model:gpt-4o', 'ext:p1', 100);
    expect(rotator.orderPoolPortKeys('ext_model:gpt-4o', ports)[0]).toBe('ext:p1');
    rotator.recordPoolPortSuccess('ext_model:gpt-4o', 'ext:p1', 100);
    // Đủ 2 lượt -> xoay sang ext:p2
    expect(rotator.orderPoolPortKeys('ext_model:gpt-4o', ports)[0]).toBe('ext:p2');

    // 3. Sticky preferredAccount giữ nguyên ext:p3 ngay cả khi đang ở round-robin
    expect(rotator.orderPoolPortKeys('ext_model:gpt-4o', ports, { preferredAccount: 'ext:p3' })).toEqual([
      'ext:p3',
      'ext:p1',
      'ext:p2'
    ]);

    // 4. least-traffic chọn port có ít token nhất
    rotator.setRotationConfig({ strategy: 'least-traffic', requestsPerTurn: 1 });
    expect(
      rotator.orderPoolPortKeys(scope, ports, {
        tokensByKey: { 'ext:p1': 900, 'ext:p2': 100, 'ext:p3': 500 }
      })[0]
    ).toBe('ext:p2');

    // 5. fixed ghim cứng activeProfile nếu nằm trong nhóm port chứa model
    manager.setActiveProfile('ext:p2');
    rotator.setRotationConfig({ strategy: 'fixed', requestsPerTurn: 1 });
    expect(rotator.orderPoolPortKeys(scope, ports)).toEqual(['ext:p2']);

    // Rút cáp ext:p2 -> fixed trả rỗng (không nhảy sang p1/p3)
    rotator.toggleProfileDisabled('ext:p2', true);
    expect(rotator.orderPoolPortKeys(scope, ports)).toEqual([]);
  });

  test('policy block (403 TOS / service disabled) is permanent: no time-based auto-unban, survives restart, cleared only explicitly', async () => {
    rotator.setStrategy('round-robin');
    const tried: string[] = [];
    const { accountUsed } = await rotator.executeWithFailover(async (creds) => {
      tried.push(creds.profile);
      if (creds.profile === 'acc1') {
        const err: any = new Error('403 TOS_VIOLATION: violation of Terms of Service');
        err.status = 403;
        throw err;
      }
      return 'ok';
    });

    expect(accountUsed).toBe('acc3');
    expect(tried).toEqual(['acc1', 'acc3']);

    const raw = manager.getRawProfile('acc1')!;
    expect(raw.isBlockedAntigravity).toBe(true);
    expect(raw.blockType).toBe('policy');
    expect(raw.bannedUntil).toBeUndefined();

    // Kể cả khi có ai đó ghi bannedUntil trong quá khứ, policy block vẫn không được tự mở
    manager.setBlockedAntigravity('acc1', true, Date.now() - 1000, 'policy');
    const restartedRotator = new AccountRotator(manager);
    expect(await restartedRotator.getAvailableAccounts()).toEqual(['acc2', 'acc3']);
    const acc1Summary = manager.listProfiles().find((p) => p.name === 'acc1')!;
    expect(restartedRotator.isAccountBanned(acc1Summary, Date.now() + 365 * 86400 * 1000)).toBe(true);

    // Chỉ khi gỡ thủ công / probe OK / chuyển transport mới mở lại
    restartedRotator.unbanAccount('acc1');
    expect(await restartedRotator.getAvailableAccounts()).toEqual(['acc1', 'acc2', 'acc3']);
    expect(manager.getRawProfile('acc1')!.blockType).toBeUndefined();
  });

  test('autoRecoverBlockedAccounts includes blocked token accounts (not only oauth)', async () => {
    const data = storage.load();
    data.profiles['blocked-token'] = {
      name: 'blocked-token',
      email: 'blockedtoken@gmail.com',
      type: 'token',
      isBlockedAntigravity: true,
      blockType: 'policy',
      tokens: { access_token: 'tok' },
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    storage.save(data);

    jest.spyOn(rotator, 'triggerAutoUpgradeToWeb').mockImplementation(async () => {});
    const res = await rotator.autoRecoverBlockedAccounts();
    expect(res.triggered).toContain('blocked-token');
  });

  test('upgrade to Web Mode preserves original transport/tokens and restoreOauthFromWebSession brings it back', () => {
    manager.addDirectTokenProfile('tok1', 'tok1@gmail.com', 'access-original', 'refresh-original');
    const upgraded = manager.upgradeOauthToWebSession('tok1', '__Secure-1PSID=abc');
    expect(upgraded.type).toBe('web_session');
    expect(upgraded.originalType).toBe('token');
    expect(upgraded.originalTokens?.access_token).toBe('access-original');

    // Phải lưu bền vững qua SQLite (giả lập đọc lại từ đĩa)
    storage.invalidateCache();
    const persisted = manager.getRawProfile('tok1')!;
    expect(persisted.originalType).toBe('token');
    expect(persisted.originalTokens?.refresh_token).toBe('refresh-original');
    expect(persisted.blockType).toBeUndefined();

    const restored = manager.restoreOauthFromWebSession('tok1');
    expect(restored.type).toBe('token');
    expect(restored.cookies).toBeUndefined();
    expect(restored.tokens.access_token).toBe('access-original');
    expect(restored.tokens.refresh_token).toBe('refresh-original');
    expect(restored.originalType).toBeUndefined();
    expect(restored.originalTokens).toBeUndefined();

    // Profile Web thuần (không có token gốc) thì không thể khôi phục
    manager.addWebSessionProfile('webonly', '__Secure-1PSID=zzz', 'webonly@gmail.com');
    expect(() => manager.restoreOauthFromWebSession('webonly')).toThrow(/không còn token/i);
  });

  test('fixedFallbackPolicy: strict blocks fallback, resilient falls back when pinned port is unavailable (rotator + pool)', async () => {
    manager.setActiveProfile('acc2');
    rotator.setRotationConfig({ strategy: 'fixed', fixedFallbackPolicy: 'strict' });
    rotator.toggleProfileDisabled('acc2', true);
    await expect(rotator.getNextAccount()).rejects.toMatchObject({ status: 503 });

    rotator.setRotationConfig({ fixedFallbackPolicy: 'resilient' });
    expect(rotator.getRotationConfig().fixedFallbackPolicy).toBe('resilient');
    // Lưu bền vững qua SQLite
    expect(new AccountRotator(manager).getRotationConfig().fixedFallbackPolicy).toBe('resilient');

    const avail = await rotator.getAvailableAccounts();
    expect(avail).toEqual(['acc1', 'acc3']);
    const next = await rotator.getNextAccount();
    expect(['acc1', 'acc3']).toContain(next.profile);

    // orderPoolPortKeys: resilient ưu tiên cổng ghim nếu khả dụng, fallback khi cổng ghim bị rút cáp
    manager.setActiveProfile('ext:p2');
    rotator.setRotationConfig({ strategy: 'fixed', fixedFallbackPolicy: 'resilient' });
    expect(rotator.orderPoolPortKeys('ext_model:x', ['ext:p1', 'ext:p2', 'ext:p3'])).toEqual(['ext:p2']);
    rotator.toggleProfileDisabled('ext:p2', true);
    expect(rotator.orderPoolPortKeys('ext_model:x', ['ext:p1', 'ext:p2', 'ext:p3'])).toEqual(['ext:p1', 'ext:p3']);

    // strict: cổng ghim không khả dụng -> trả rỗng, không nhảy cổng
    rotator.setRotationConfig({ fixedFallbackPolicy: 'strict' });
    expect(rotator.orderPoolPortKeys('ext_model:x', ['ext:p1', 'ext:p2', 'ext:p3'])).toEqual([]);
  });

  test('Google default pool excludes agy_acp and deepseek_web_session accounts', async () => {
    storage.getSqlite().saveProfile({
      name: 'acp-only',
      email: 'acp@gmail.com',
      type: 'agy_acp',
      tokens: { access_token: 'agy_acp_session' },
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    storage.getSqlite().saveProfile({
      name: 'dsweb-only',
      email: 'dsweb@gmail.com',
      type: 'deepseek_web_session',
      tokens: { access_token: 'ds_user_tok' },
      createdAt: Date.now(),
      updatedAt: Date.now()
    });
    storage.invalidateCache();

    // Tạm tắt 3 tài khoản Google -> không được phép rơi xuống acp-only hoặc dsweb-only
    rotator.toggleProfileDisabled('acc1', true);
    rotator.toggleProfileDisabled('acc2', true);
    rotator.toggleProfileDisabled('acc3', true);

    expect(await rotator.getAvailableAccounts()).toEqual([]);
  });
});
