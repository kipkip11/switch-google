import { DaemonManager } from '../src/services/daemon';

describe('DaemonManager', () => {
  let daemon: DaemonManager;

  beforeEach(() => {
    daemon = new DaemonManager();
  });

  test('should initialize and return daemon status structure', () => {
    const status = daemon.getStatus(1909);
    expect(status).toHaveProperty('isRunning');
    expect(status).toHaveProperty('port', 1909);
    expect(status).toHaveProperty('autoStartEnabled');
    expect(status).toHaveProperty('logFile');
  });

  test('should detect process alive state safely', () => {
    // Current node process PID is always alive
    expect(daemon.isProcessAlive(process.pid)).toBe(true);
    // Non-existent PID 99999999 should return false
    expect(daemon.isProcessAlive(99999999)).toBe(false);
  });

  test('should check GitHub update structure including CI/CD verification without throwing', async () => {
    const result = await daemon.checkGithubUpdates();
    expect(result).toHaveProperty('hasUpdate');
    expect(result).toHaveProperty('currentVersion');
    expect(result).toHaveProperty('ciPassed');
    expect(result).toHaveProperty('ciStatus');
    expect(result).toHaveProperty('safeToAutoUpdate');
    expect(typeof result.hasUpdate).toBe('boolean');
    expect(typeof result.ciPassed).toBe('boolean');
    expect(typeof result.safeToAutoUpdate).toBe('boolean');
  }, 15000);

  test('should manage auto-update config properly', () => {
    const originalConfig = daemon.getAutoUpdateConfig();
    expect(typeof originalConfig.enabled).toBe('boolean');
    expect(typeof originalConfig.intervalMinutes).toBe('number');

    const updated = daemon.saveAutoUpdateConfig({ enabled: false, intervalMinutes: 120 });
    expect(updated.enabled).toBe(false);
    expect(updated.intervalMinutes).toBe(120);

    const reloaded = daemon.getAutoUpdateConfig();
    expect(reloaded.enabled).toBe(false);
    expect(reloaded.intervalMinutes).toBe(120);

    // Restore
    daemon.saveAutoUpdateConfig({ enabled: true, intervalMinutes: 60 });
  });

  test('should correctly parse CI/CD check runs status', async () => {
    // Test passed scenario
    const mockPassed = jest.spyOn(daemon as any, 'fetchGithubJson').mockResolvedValueOnce({
      total_count: 2,
      check_runs: [
        { status: 'completed', conclusion: 'success' },
        { status: 'completed', conclusion: 'success' }
      ]
    });
    const passedRes = await daemon.checkCiCdStatus('mock-sha-pass');
    expect(passedRes.passed).toBe(true);
    expect(passedRes.status).toBe('success');
    mockPassed.mockRestore();

    // Test in-progress scenario
    const mockInProgress = jest.spyOn(daemon as any, 'fetchGithubJson').mockResolvedValueOnce({
      total_count: 2,
      check_runs: [
        { status: 'completed', conclusion: 'success' },
        { status: 'in_progress', conclusion: null }
      ]
    });
    const inProgressRes = await daemon.checkCiCdStatus('mock-sha-running');
    expect(inProgressRes.passed).toBe(false);
    expect(inProgressRes.status).toBe('in_progress');
    mockInProgress.mockRestore();

    // Test failed scenario
    const mockFailed = jest.spyOn(daemon as any, 'fetchGithubJson').mockResolvedValueOnce({
      total_count: 2,
      check_runs: [
        { status: 'completed', conclusion: 'failure' },
        { status: 'completed', conclusion: 'success' }
      ]
    });
    const failedRes = await daemon.checkCiCdStatus('mock-sha-fail');
    expect(failedRes.passed).toBe(false);
    expect(failedRes.status).toBe('failed');
    mockFailed.mockRestore();
  });

  test('should not misidentify IDE or Terminal XPC_SERVICE_NAME as Switch Google launchd service', () => {
    const autoStartSpy = jest.spyOn(daemon, 'isAutoStartEnabled');

    // IDE / Terminal inherited XPC_SERVICE_NAME must ALWAYS return false on macOS
    autoStartSpy.mockReturnValue(true);
    expect(
      daemon.isManagedByServiceManager(
        { XPC_SERVICE_NAME: 'application.com.google.antigravity-ide.31728007.31728013' },
        'darwin'
      )
    ).toBe(false);
    expect(
      daemon.isManagedByServiceManager({ XPC_SERVICE_NAME: 'application.com.apple.Terminal.1234' }, 'darwin')
    ).toBe(false);
    expect(daemon.isManagedByServiceManager({ XPC_SERVICE_NAME: '0' }, 'darwin')).toBe(false);
    expect(daemon.isManagedByServiceManager({}, 'darwin')).toBe(false);

    // Exact LaunchAgent label returns true ONLY when plist/auto-start is enabled
    expect(
      daemon.isManagedByServiceManager({ XPC_SERVICE_NAME: 'com.switchgoogle.daemon' }, 'darwin')
    ).toBe(true);

    autoStartSpy.mockReturnValue(false);
    expect(
      daemon.isManagedByServiceManager({ XPC_SERVICE_NAME: 'com.switchgoogle.daemon' }, 'darwin')
    ).toBe(false);

    // Linux systemd check
    autoStartSpy.mockReturnValue(true);
    expect(daemon.isManagedByServiceManager({ INVOCATION_ID: 'abc123' }, 'linux')).toBe(true);
    expect(daemon.isManagedByServiceManager({}, 'linux')).toBe(false);

    autoStartSpy.mockRestore();
  });

  test('should generate valid Windows Startup VBS and macOS LaunchAgent plist with WorkingDirectory', () => {
    const vbs = DaemonManager.buildWindowsStartupVbs(
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\Users\\demo\\switch-google\\dist\\cli.js',
      'C:\\Users\\demo\\switch-google',
      1909
    );
    expect(vbs).toContain('Set WshShell = CreateObject("WScript.Shell")');
    expect(vbs).toContain('WshShell.CurrentDirectory = "C:\\Users\\demo\\switch-google"');
    expect(vbs).toContain('daemon start -p 1909');
    expect(vbs).toContain(', 0, False');

    const plist = DaemonManager.buildMacLaunchAgentPlist({
      nodeBin: '/usr/local/bin/node',
      cliScript: '/Users/demo/switch-google/dist/cli.js',
      appRoot: '/Users/demo/switch-google',
      port: 1909,
      homeDir: '/Users/demo',
      mergedPath: '/usr/local/bin:/usr/bin',
      logFile: '/Users/demo/.switch-google/daemon.log'
    });
    expect(plist).toContain('<string>com.switchgoogle.daemon</string>');
    expect(plist).toContain('<key>WorkingDirectory</key>');
    expect(plist).toContain('<string>/Users/demo/switch-google</string>');
    expect(plist).toContain('<key>RunAtLoad</key>');
    expect(plist).toContain('<key>KeepAlive</key>');

    const status = daemon.getStatus(1909);
    expect(status).toHaveProperty('platform');
    expect(status).toHaveProperty('autoStartMechanism');
    expect(status).toHaveProperty('autoStartPath');
    expect(status).toHaveProperty('managedByServiceManager');
  });
});
