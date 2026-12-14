import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import {
  findChromiumExecutable,
  connectCdp,
  getFreePort,
  isCdpAlive,
  getIsolatedAuthProfileDir,
  sanitizeExtractedEmail,
  evaluateCapturedEmailMatch,
  buildChromeLaunchArgs,
  ensureOwnedDirectoryHierarchy,
  cleanupOrphanAuthChrome,
  getActiveWebCaptureStatus,
  cancelActiveWebCapture,
  shouldCleanupProfileDirInFinally,
  __setActiveCaptureSessionForTesting
} from '../src/services/webAuthAutomator';
import { AccountRotator } from '../src/profiles/rotator';

describe('webAuthAutomator', () => {
  afterEach(() => {
    __setActiveCaptureSessionForTesting(null);
  });

  it('should allocate a valid free port dynamically', async () => {
    const port = await getFreePort();
    expect(typeof port).toBe('number');
    expect(port).toBeGreaterThan(1024);
    expect(port).toBeLessThan(65536);
  });

  it('should find a valid chromium executable or return null gracefully', () => {
    const execPath = findChromiumExecutable();
    if (execPath) {
      expect(typeof execPath).toBe('string');
      expect(execPath.length).toBeGreaterThan(0);
    } else {
      expect(execPath).toBeNull();
    }
  });

  it('should correctly detect CDP endpoint alive state', async () => {
    // 1. Unreachable port returns false
    const deadStatus = await isCdpAlive(59998);
    expect(deadStatus).toBe(false);

    // 2. Active mock CDP server returns true
    const server = http.createServer((req, res) => {
      if (req.url === '/json/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:1234/test' }));
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    const activePort: number = await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        resolve((server.address() as any).port);
      });
    });

    try {
      const aliveStatus = await isCdpAlive(activePort);
      expect(aliveStatus).toBe(true);
    } finally {
      server.close();
    }
  });

  it('should fail gracefully when connecting to an unreachable CDP endpoint', async () => {
    // Port 59999 is unlikely to be listening
    await expect(connectCdp('ws://127.0.0.1:59999/devtools/browser/invalid')).rejects.toThrow();
  });

  describe('MAC-24: Per-Account Isolated Auth Profile & Zero Cross-Account Cookie Leak', () => {
    it('should generate distinct deterministic profile directories per target email and default fallback', () => {
      const fakeHome = '/tmp/fake-home-sg';
      const dirA = getIsolatedAuthProfileDir('alice@gmail.com', fakeHome);
      const dirAUpper = getIsolatedAuthProfileDir('  ALICE@GMAIL.COM  ', fakeHome);
      const dirB = getIsolatedAuthProfileDir('bob@gmail.com', fakeHome);
      const dirDefault = getIsolatedAuthProfileDir(undefined, fakeHome);

      const expectedHashA = crypto.createHash('sha256').update('alice@gmail.com').digest('hex').slice(0, 12);
      expect(dirA).toBe(path.join(fakeHome, '.switch-google', 'chrome_auth_profiles', expectedHashA));
      expect(dirA).toBe(dirAUpper);
      expect(dirA).not.toBe(dirB);
      expect(dirDefault).toBe(path.join(fakeHome, '.switch-google', 'chrome_auth_profiles', 'default'));
    });

    it('should reject cross-account cookie assignment when detectedEmail mismatches targetEmail', () => {
      expect(evaluateCapturedEmailMatch('alice@gmail.com', 'bob@gmail.com')).toEqual({
        matched: false,
        reason: 'email_mismatch'
      });
      expect(evaluateCapturedEmailMatch('ALICE@gmail.com', 'alice@gmail.com')).toEqual({ matched: true });
      expect(evaluateCapturedEmailMatch('', 'bob@gmail.com')).toEqual({ matched: true });
      expect(evaluateCapturedEmailMatch('alice@gmail.com', undefined)).toEqual({ matched: true });
    });

    it('should create isolated profile hierarchy cleanly inside temporary root', () => {
      const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-auth-hier-'));
      try {
        const stopRoot = path.join(tmpHome, '.switch-google');
        const profileDir = getIsolatedAuthProfileDir('test@example.com', tmpHome);
        ensureOwnedDirectoryHierarchy(profileDir, stopRoot);
        expect(fs.existsSync(stopRoot)).toBe(true);
        expect(fs.existsSync(profileDir)).toBe(true);
      } finally {
        fs.rmSync(tmpHome, { recursive: true, force: true });
      }
    });
  });

  describe('MAC-25: Clean macOS Chrome Flags & Zero Shell Injection', () => {
    it('should omit automation/ChromeDriver/sandbox flags on macOS', () => {
      const args = buildChromeLaunchArgs('/tmp/profile', 'https://gemini.google.com/app', {
        platform: 'darwin',
        isRootWithoutDrop: false
      });

      const forbiddenFlags = [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-gpu',
        '--disable-background-networking',
        '--exclude-switches=enable-automation',
        '--disable-infobars'
      ];
      for (const flag of forbiddenFlags) {
        expect(args).not.toContain(flag);
      }
      expect(args).toContain('--remote-debugging-port=0');
      expect(args).toContain('--user-data-dir=/tmp/profile');
      expect(args).toContain('--disable-blink-features=AutomationControlled');
      expect(args[args.length - 1]).toBe('https://gemini.google.com/app');
    });

    it('should only add --no-sandbox on Linux root when privilege drop is unavailable', () => {
      const argsLinuxRoot = buildChromeLaunchArgs('/tmp/profile', 'https://gemini.google.com/app', {
        platform: 'linux',
        isRootWithoutDrop: true
      });
      expect(argsLinuxRoot).toContain('--no-sandbox');
      expect(argsLinuxRoot).toContain('--disable-dev-shm-usage');

      const argsLinuxNormal = buildChromeLaunchArgs('/tmp/profile', 'https://gemini.google.com/app', {
        platform: 'linux',
        isRootWithoutDrop: false
      });
      expect(argsLinuxNormal).not.toContain('--no-sandbox');
    });

    it('should not use shell interpolation (exec/execSync) or dead code in webAuthAutomator.ts', () => {
      const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'webAuthAutomator.ts'), 'utf8');
      expect(src).not.toMatch(/\bexecSync\b/);
      expect(src).not.toMatch(/import\(['"]child_process['"]\)/);
      expect(src).not.toMatch(/\bgetPersistentAuthProfileDir\b/);
      expect(src).not.toMatch(/\blistChromeUserProfiles\b/);
      expect(src).not.toMatch(/\bfindTrustedChromeProfile\b/);
      expect(src).toContain("'sudo', '-n', '-H', '-u'");
    });
  });

  describe('MAC-26: Orphan Cleanup, Race Guard, Cancel UX & Rotator No-Auto-Spawn', () => {
    it('should report active status, call Browser.close + cleanupOrphanAuthChrome on cancel, and remove lock files', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-cancel-test-'));
      try {
        for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort']) {
          fs.writeFileSync(path.join(tmpDir, f), 'lock');
        }

        const cdpMethods: string[] = [];
        let cdpClosed = false;
        let procKilled = false;
        const pkillPatterns: string[] = [];

        __setActiveCaptureSessionForTesting({
          id: 'session_1',
          targetEmail: 'alice@gmail.com',
          profileDir: tmpDir,
          startedAt: Date.now() - 5000,
          browserProcess: {
            killed: false,
            kill: () => {
              procKilled = true;
              return true;
            }
          } as any,
          cdpClient: {
            send: async (method: string) => {
              cdpMethods.push(method);
              return {};
            },
            close: () => {
              cdpClosed = true;
            }
          },
          aborted: false
        });

        const statusBefore = getActiveWebCaptureStatus();
        expect(statusBefore.active).toBe(true);
        expect(statusBefore.targetEmail).toBe('alice@gmail.com');
        expect(statusBefore.profileDir).toBe(tmpDir);

        const cancelled = cancelActiveWebCapture('test cancel', {
          platform: 'darwin',
          pkillRunner: (pattern) => pkillPatterns.push(pattern)
        });

        expect(cancelled).toBe(true);
        expect(getActiveWebCaptureStatus().active).toBe(false);
        expect(cdpMethods).toContain('Browser.close');
        expect(cdpClosed).toBe(true);
        expect(procKilled).toBe(true);
        expect(pkillPatterns).toEqual([`--user-data-dir=${tmpDir}`]);
        expect(fs.existsSync(path.join(tmpDir, 'SingletonLock'))).toBe(false);
        expect(fs.existsSync(path.join(tmpDir, 'DevToolsActivePort'))).toBe(false);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('should clean orphan chrome_auth_profiles even when activeCaptureSession is null', () => {
      const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-orphan-home-'));
      try {
        const isolatedDir = getIsolatedAuthProfileDir('orphan@gmail.com', tmpHome);
        fs.mkdirSync(isolatedDir, { recursive: true });
        fs.writeFileSync(path.join(isolatedDir, 'SingletonLock'), 'stale');

        const pkillPatterns: string[] = [];
        const cancelled = cancelActiveWebCapture('cleanup orphan', {
          baseHomeDir: tmpHome,
          platform: 'darwin',
          pkillRunner: (pattern) => pkillPatterns.push(pattern)
        });

        expect(cancelled).toBe(true);
        expect(pkillPatterns).toContain(`--user-data-dir=${isolatedDir}`);
        expect(fs.existsSync(path.join(isolatedDir, 'SingletonLock'))).toBe(false);
      } finally {
        fs.rmSync(tmpHome, { recursive: true, force: true });
      }
    });

    it('should prevent old session finally block from killing a newly started session on the same profileDir', () => {
      const sharedDir = '/tmp/profile-a';
      const otherDir = '/tmp/profile-b';

      // Phiên mới (session_2) đang chạy trên cùng sharedDir -> phiên cũ (session_1) KHÔNG được cleanup
      expect(shouldCleanupProfileDirInFinally('session_1', sharedDir, { id: 'session_2', profileDir: sharedDir })).toBe(false);
      // Phiên mới chạy trên otherDir -> phiên cũ được phép cleanup sharedDir
      expect(shouldCleanupProfileDirInFinally('session_1', sharedDir, { id: 'session_2', profileDir: otherDir })).toBe(true);
      // Không có phiên mới hoặc chính mình đang active -> được phép cleanup
      expect(shouldCleanupProfileDirInFinally('session_1', sharedDir, { id: 'session_1', profileDir: sharedDir })).toBe(true);
      expect(shouldCleanupProfileDirInFinally('session_1', sharedDir, null)).toBe(true);
    });

    it('should clean lock files safely via cleanupOrphanAuthChrome', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-lock-clean-'));
      try {
        fs.writeFileSync(path.join(tmpDir, 'SingletonLock'), '1');
        fs.writeFileSync(path.join(tmpDir, 'DevToolsActivePort'), '9222');
        const called: string[] = [];
        const res = cleanupOrphanAuthChrome(tmpDir, {
          platform: 'darwin',
          pkillRunner: (p) => called.push(p)
        });
        expect(res.killedProcesses).toBe(true);
        expect(res.removedLockFiles).toEqual(expect.arrayContaining(['SingletonLock', 'DevToolsActivePort']));
        expect(called).toEqual([`--user-data-dir=${tmpDir}`]);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('should hide #web-capture-stale-warning after cancel and expose Cách 2 fallback in UI', () => {
      const switchViewJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'switch-view.js'), 'utf8');
      const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');

      // BUG-02: cancelActiveWebCapture phải đặt display = 'none'
      const cancelFnMatch = switchViewJs.match(/window\.cancelActiveWebCapture\s*=\s*async function[\s\S]*?\n  \};/);
      expect(cancelFnMatch).not.toBeNull();
      expect(cancelFnMatch![0]).toContain("staleWarning.style.display = 'none'");
      expect(cancelFnMatch![0]).not.toContain("staleWarning.style.display = 'block'");

      // Nút chuyển nhanh sang Cách 2
      expect(indexHtml).toContain('btn-fallback-manual-cookie');
      expect(indexHtml).toContain('focusManualWebCookie()');
      expect(switchViewJs).toContain('window.focusManualWebCookie');
    });

    it('should NOT auto-spawn Chrome in AccountRotator when encountering 403 TOS_VIOLATION', async () => {
      const mockSqlite: any = {
        getRotationConfig: () => ({
          mode: 'round-robin',
          requestsPerTurn: 5,
          tokensPerTurn: 100000,
          autoRotateOn429: true,
          cooldownSeconds: 60,
          maxConcurrentPerAccount: 5,
          softRpmLimit: 30,
          minGapMs: 0
        }),
        getAccountStats: () => null,
        upsertAccountStats: jest.fn(),
        recordUsage: jest.fn()
      };
      const mockManager: any = {
        getStorage: () => ({ getSqlite: () => mockSqlite }),
        listProfiles: () => [
          {
            name: 'banned-acc',
            email: 'banned@gmail.com',
            type: 'oauth',
            active: true,
            status: 'active',
            blockedAntigravity: false
          }
        ],
        getRawProfile: () => ({
          name: 'banned-acc',
          email: 'banned@gmail.com',
          type: 'oauth',
          tokens: { access_token: 'tok', expiry_date: Date.now() + 60000 }
        }),
        getTokenForProfile: async () => ({
          profile: 'banned-acc',
          access_token: 'tok',
          email: 'banned@gmail.com',
          expiry_date: Date.now() + 60000
        }),
        setBlockedAntigravity: jest.fn(),
        recordProfileUsage: jest.fn()
      };
      const rotator = new AccountRotator(mockManager);
      const spyAutoUpgrade = jest.spyOn(rotator, 'triggerAutoUpgradeToWeb');

      await expect(
        rotator.executeWithFailover(async () => {
          const err: any = new Error('403 PERMISSION_DENIED: TOS_VIOLATION');
          err.status = 403;
          throw err;
        })
      ).rejects.toThrow('TOS_VIOLATION');

      // Policy block (TOS_VIOLATION) phải được lưu là khóa vĩnh viễn (blockType='policy', không có bannedUntil)
      // để không tự mở khóa lại sau 24h, đồng thời KHÔNG tự spawn Chrome.
      expect(mockManager.setBlockedAntigravity).toHaveBeenCalledWith(
        'banned-acc',
        true,
        undefined,
        'policy',
        expect.objectContaining({ reason: expect.stringContaining('TOS_VIOLATION') })
      );
      expect(spyAutoUpgrade).not.toHaveBeenCalled();
    });
  });

  describe('sanitizeExtractedEmail', () => {
    it('strips Google inline script Unicode escape prefixes like \\u003d / u003d / %3D', () => {
      expect(sanitizeExtractedEmail('Email\\u003deco2026v2@gmail.com')).toBe('eco2026v2@gmail.com');
      expect(sanitizeExtractedEmail('u003dhoangnamkipkip@gmail.com')).toBe('hoangnamkipkip@gmail.com');
      expect(sanitizeExtractedEmail('https://gemini.google.com/?authuser%3Duser.test@gmail.com')).toBe('user.test@gmail.com');
      expect(sanitizeExtractedEmail('  Normal.User@Gmail.com  ')).toBe('normal.user@gmail.com');
      expect(evaluateCapturedEmailMatch('u003deco2026v2@gmail.com', 'eco2026v2@gmail.com')).toEqual({ matched: true });
    });
  });
});
