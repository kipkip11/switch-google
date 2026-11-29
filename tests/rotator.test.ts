import fs from 'fs';
import path from 'path';
import os from 'os';
import { ProfileStorage } from '../src/auth/storage';
import { ProfileManager } from '../src/profiles/manager';
import { AccountRotator } from '../src/profiles/rotator';

describe('AccountRotator', () => {
  let tempDir: string;
  let storage: ProfileStorage;
  let manager: ProfileManager;
  let rotator: AccountRotator;

  beforeEach(() => {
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
});
