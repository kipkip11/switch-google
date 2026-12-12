"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEEPSEEK_SESSION_COOKIE_NAME = exports.DEEPSEEK_WEB_START_URL = void 0;
exports.findChromiumExecutable = findChromiumExecutable;
exports.getIsolatedAuthProfileDir = getIsolatedAuthProfileDir;
exports.getDeepSeekAuthProfileDir = getDeepSeekAuthProfileDir;
exports.sanitizeExtractedEmail = sanitizeExtractedEmail;
exports.evaluateCapturedEmailMatch = evaluateCapturedEmailMatch;
exports.buildChromeLaunchArgs = buildChromeLaunchArgs;
exports.connectCdp = connectCdp;
exports.getFreePort = getFreePort;
exports.isCdpAlive = isCdpAlive;
exports.__setActiveCaptureSessionForTesting = __setActiveCaptureSessionForTesting;
exports.shouldCleanupProfileDirInFinally = shouldCleanupProfileDirInFinally;
exports.getActiveWebCaptureStatus = getActiveWebCaptureStatus;
exports.ensureOwnedDirectoryHierarchy = ensureOwnedDirectoryHierarchy;
exports.cleanupOrphanAuthChrome = cleanupOrphanAuthChrome;
exports.cleanupAllOrphanAuthProfiles = cleanupAllOrphanAuthProfiles;
exports.cancelActiveWebCapture = cancelActiveWebCapture;
exports.autoCaptureGeminiWebSession = autoCaptureGeminiWebSession;
exports.isDeepSeekCookieDomain = isDeepSeekCookieDomain;
exports.buildDeepSeekTokenExtractionScript = buildDeepSeekTokenExtractionScript;
exports.autoCaptureDeepSeekWebSession = autoCaptureDeepSeekWebSession;
const http_1 = __importDefault(require("http"));
const net_1 = __importDefault(require("net"));
const crypto_1 = __importDefault(require("crypto"));
const child_process_1 = require("child_process");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const os_1 = __importDefault(require("os"));
const geminiWebClient_1 = require("./geminiWebClient");
/**
 * Tìm đường dẫn thực thi của trình duyệt nhân Chromium trên hệ thống
 */
function findChromiumExecutable() {
    // 1. Kiểm tra biến môi trường CHROME_PATH trước tiên
    if (process.env.CHROME_PATH && fs_1.default.existsSync(process.env.CHROME_PATH)) {
        return process.env.CHROME_PATH;
    }
    const platform = os_1.default.platform();
    const candidates = [];
    if (platform === 'darwin') {
        candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path_1.default.join(os_1.default.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', path_1.default.join(os_1.default.homedir(), 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'), '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', path_1.default.join(os_1.default.homedir(), 'Applications/Brave Browser.app/Contents/MacOS/Brave Browser'), '/Applications/Chromium.app/Contents/MacOS/Chromium', path_1.default.join(os_1.default.homedir(), 'Applications/Chromium.app/Contents/MacOS/Chromium'), '/Applications/Arc.app/Contents/MacOS/Arc');
    }
    else if (platform === 'win32') {
        const progFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
        const progFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
        const localAppData = process.env['LOCALAPPDATA'] || path_1.default.join(os_1.default.homedir(), 'AppData', 'Local');
        candidates.push(path_1.default.join(progFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'), path_1.default.join(progFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path_1.default.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'), path_1.default.join(progFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path_1.default.join(progFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path_1.default.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path_1.default.join(localAppData, 'CocCoc', 'Browser', 'Application', 'browser.exe'), path_1.default.join(progFiles, 'CocCoc', 'Browser', 'Application', 'browser.exe'), path_1.default.join(progFilesX86, 'CocCoc', 'Browser', 'Application', 'browser.exe'), path_1.default.join(progFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), path_1.default.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'));
    }
    else {
        // Linux / Ubuntu / Debian / Fedora / Arch
        candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/brave-browser', '/var/lib/flatpak/exports/bin/org.chromium.Chromium', '/var/lib/flatpak/exports/bin/com.google.Chrome');
    }
    for (const candidate of candidates) {
        if (fs_1.default.existsSync(candidate)) {
            return candidate;
        }
    }
    // 2. Fallback quét qua PATH thông qua which/where
    const binNames = platform === 'win32'
        ? ['chrome.exe', 'msedge.exe', 'brave.exe']
        : ['google-chrome-stable', 'google-chrome', 'chromium-browser', 'chromium', 'microsoft-edge-stable', 'microsoft-edge', 'brave-browser'];
    for (const bin of binNames) {
        try {
            const lookupBin = platform === 'win32' ? 'where' : 'which';
            const foundPath = (0, child_process_1.execFileSync)(lookupBin, [bin], { stdio: ['ignore', 'pipe', 'ignore'] })
                .toString()
                .trim()
                .split(/\r?\n/)[0];
            if (foundPath && fs_1.default.existsSync(foundPath)) {
                return foundPath;
            }
        }
        catch (_) { }
    }
    return null;
}
/**
 * Tạo đường dẫn profile Chrome bền vững cô lập theo từng email mục tiêu (MAC-24):
 * ~/.switch-google/chrome_auth_profiles/<sha256(email).slice(0,12)> hoặc 'default'.
 * Giữ được trust score cho từng tài khoản mà tuyệt đối không rò rỉ/nhiễm chéo Cookie giữa tài khoản A và B.
 */
function getIsolatedAuthProfileDir(targetEmail, baseHomeDir) {
    const home = baseHomeDir || os_1.default.homedir();
    const profilesRoot = path_1.default.join(home, '.switch-google', 'chrome_auth_profiles');
    const normalizedEmail = (targetEmail || '').trim().toLowerCase();
    const bucket = normalizedEmail
        ? crypto_1.default.createHash('sha256').update(normalizedEmail).digest('hex').slice(0, 12)
        : 'default';
    return path_1.default.join(profilesRoot, bucket);
}
/**
 * Bucket profile Chrome riêng cho DeepSeek Web: ~/.switch-google/deepseek_auth_profiles/<sha12(accountKey)>.
 * Tách khỏi bucket Google để cookie/quota không nhiễm chéo giữa 2 nhà cung cấp.
 */
function getDeepSeekAuthProfileDir(accountKey, baseHomeDir) {
    const home = baseHomeDir || os_1.default.homedir();
    const root = path_1.default.join(home, '.switch-google', 'deepseek_auth_profiles');
    const normalized = (accountKey || '').trim().toLowerCase();
    const bucket = normalized
        ? crypto_1.default.createHash('sha256').update(normalized).digest('hex').slice(0, 12)
        : 'default';
    return path_1.default.join(root, bucket);
}
/**
 * Làm sạch địa chỉ email trích xuất từ HTML/script của Google (loại bỏ tiền tố Unicode escape như \u003d / u003d / %3D).
 */
function sanitizeExtractedEmail(raw) {
    if (!raw)
        return '';
    const decoded = String(raw)
        .replace(/\\+u003d/gi, '=')
        .replace(/\\+u0026/gi, '&')
        .replace(/\\+u0022/gi, '"')
        .replace(/\\+u003[ce]/gi, ' ')
        .replace(/%3d/gi, '=')
        .trim();
    const m = decoded.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    if (!m || !m[1])
        return '';
    return m[1].replace(/^(?:u003d)+/i, '').trim().toLowerCase();
}
/**
 * Kiểm tra khớp email trích xuất từ phiên trình duyệt với email mục tiêu (MAC-24).
 * Chống ghi nhầm cookie tài khoản A cho profile tài khoản B.
 */
function evaluateCapturedEmailMatch(detectedEmail, targetEmail) {
    const normTarget = sanitizeExtractedEmail(targetEmail) || (targetEmail || '').trim().toLowerCase();
    const normDetected = sanitizeExtractedEmail(detectedEmail) || (detectedEmail || '').trim().toLowerCase();
    if (normTarget && normTarget.includes('@') && normDetected && normDetected.includes('@')) {
        if (normDetected !== normTarget) {
            return { matched: false, reason: 'email_mismatch' };
        }
    }
    return { matched: true };
}
/**
 * Dựng danh sách cờ khởi chạy Chrome sạch chuẩn người dùng thật (MAC-25).
 * Không chứa bất kỳ cờ automation/ChromeDriver giả nào trên macOS/Windows.
 */
function buildChromeLaunchArgs(profileDir, startUrl, options) {
    const platform = options?.platform || process.platform;
    const args = [
        '--remote-debugging-port=0',
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-blink-features=AutomationControlled',
        '--window-position=120,80',
        '--window-size=1100,800',
        startUrl
    ];
    // Chỉ thêm --no-sandbox khi thật sự chạy trong Docker/root Linux không hạ được quyền
    if (platform === 'linux' && options?.isRootWithoutDrop) {
        args.push('--no-sandbox', '--disable-dev-shm-usage');
    }
    return args;
}
/**
 * Tạo kết nối CDP an toàn tương thích mọi phiên bản Node.js (Node 20, 22, 24+)
 */
async function connectCdp(wsUrl) {
    if (typeof globalThis.WebSocket !== 'undefined') {
        const WS = globalThis.WebSocket;
        const ws = new WS(wsUrl);
        await new Promise((res, rej) => {
            ws.onopen = () => res(true);
            ws.onerror = (e) => rej(new Error('WebSocket connection failed: ' + (e?.message || e?.type || 'error')));
            ws.onclose = (e) => {
                if (e.code !== 1000) {
                    rej(new Error(`WebSocket closed unexpectedly with code ${e.code}`));
                }
            };
        });
        let msgId = 1;
        return {
            send(method, params = {}) {
                return new Promise((resolve) => {
                    const curId = msgId++;
                    const handler = (event) => {
                        try {
                            const data = JSON.parse(event.data);
                            if (data.id === curId) {
                                ws.removeEventListener('message', handler);
                                resolve(data.result);
                            }
                        }
                        catch (_) { }
                    };
                    ws.addEventListener('message', handler);
                    ws.send(JSON.stringify({ id: curId, method, params }));
                });
            },
            close() {
                try {
                    ws.close();
                }
                catch (_) { }
            }
        };
    }
    // Fallback thuần HTTP Upgrade WebSocket cho môi trường Node 20.x
    const parsed = new URL(wsUrl);
    const secKey = crypto_1.default.randomBytes(16).toString('base64');
    return new Promise((resolve, reject) => {
        const req = http_1.default.request({
            host: parsed.hostname,
            port: parsed.port,
            path: parsed.pathname + parsed.search,
            headers: {
                'Connection': 'Upgrade',
                'Upgrade': 'websocket',
                'Sec-WebSocket-Key': secKey,
                'Sec-WebSocket-Version': '13'
            }
        });
        req.on('error', reject);
        req.on('upgrade', (_res, socket) => {
            let buffer = Buffer.alloc(0);
            let msgId = 1;
            const callbacks = new Map();
            socket.on('data', (chunk) => {
                buffer = Buffer.concat([buffer, chunk]);
                while (buffer.length >= 2) {
                    const firstByte = buffer[0];
                    const secondByte = buffer[1];
                    const isMasked = (secondByte & 0x80) !== 0;
                    let payloadLen = secondByte & 0x7f;
                    let headerLen = 2;
                    if (payloadLen === 126) {
                        if (buffer.length < 4)
                            break;
                        payloadLen = buffer.readUInt16BE(2);
                        headerLen = 4;
                    }
                    else if (payloadLen === 127) {
                        if (buffer.length < 10)
                            break;
                        payloadLen = Number(buffer.readBigUInt64BE(2));
                        headerLen = 10;
                    }
                    if (isMasked)
                        headerLen += 4;
                    if (buffer.length < headerLen + payloadLen)
                        break;
                    let payload = buffer.subarray(headerLen, headerLen + payloadLen);
                    if (isMasked) {
                        const mask = buffer.subarray(headerLen - 4, headerLen);
                        const unmasked = Buffer.alloc(payloadLen);
                        for (let i = 0; i < payloadLen; i++)
                            unmasked[i] = payload[i] ^ mask[i % 4];
                        payload = unmasked;
                    }
                    buffer = buffer.subarray(headerLen + payloadLen);
                    const opcode = firstByte & 0x0f;
                    if (opcode === 0x1) {
                        try {
                            const parsedData = JSON.parse(payload.toString('utf8'));
                            if (parsedData.id && callbacks.has(parsedData.id)) {
                                const cb = callbacks.get(parsedData.id);
                                callbacks.delete(parsedData.id);
                                cb(parsedData.result);
                            }
                        }
                        catch (_) { }
                    }
                }
            });
            resolve({
                send(method, params = {}) {
                    return new Promise((resCb) => {
                        const curId = msgId++;
                        callbacks.set(curId, resCb);
                        const msg = JSON.stringify({ id: curId, method, params });
                        const payloadBuf = Buffer.from(msg, 'utf8');
                        const mask = crypto_1.default.randomBytes(4);
                        let header;
                        if (payloadBuf.length < 126) {
                            header = Buffer.alloc(6);
                            header[0] = 0x81;
                            header[1] = 0x80 | payloadBuf.length;
                            mask.copy(header, 2);
                        }
                        else if (payloadBuf.length <= 65535) {
                            header = Buffer.alloc(8);
                            header[0] = 0x81;
                            header[1] = 0x80 | 126;
                            header.writeUInt16BE(payloadBuf.length, 2);
                            mask.copy(header, 4);
                        }
                        else {
                            header = Buffer.alloc(14);
                            header[0] = 0x81;
                            header[1] = 0x80 | 127;
                            header.writeBigUInt64BE(BigInt(payloadBuf.length), 2);
                            mask.copy(header, 10);
                        }
                        const maskedBuf = Buffer.alloc(payloadBuf.length);
                        for (let i = 0; i < payloadBuf.length; i++)
                            maskedBuf[i] = payloadBuf[i] ^ mask[i % 4];
                        socket.write(Buffer.concat([header, maskedBuf]));
                    });
                },
                close() {
                    try {
                        socket.destroy();
                    }
                    catch (_) { }
                }
            });
        });
        req.end();
    });
}
/**
 * Tìm cổng còn trống an toàn trên localhost (127.0.0.1) được cấp phát động bởi OS
 */
async function getFreePort() {
    return new Promise((resolve, reject) => {
        const server = net_1.default.createServer();
        server.unref();
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const port = server.address().port;
            server.close(() => resolve(port));
        });
    });
}
/**
 * Kiểm tra cổng CDP của Chrome còn đang phản hồi hay không
 */
async function isCdpAlive(port) {
    return new Promise((resolve) => {
        const req = http_1.default.get(`http://127.0.0.1:${port}/json/version`, (res) => {
            resolve(res.statusCode === 200);
        });
        req.on('error', () => resolve(false));
        req.setTimeout(800, () => {
            req.destroy();
            resolve(false);
        });
    });
}
let activeCaptureSession = null;
/**
 * Helper test-only (hermetic) để kiểm chứng trạng thái session & Race Guard trong unit tests
 */
function __setActiveCaptureSessionForTesting(session) {
    activeCaptureSession = session;
}
/**
 * Helper kiểm tra Race Condition Guard cho khối finally (MAC-26):
 * Chỉ cho phép dọn orphan profileDir nếu phiên hiện tại vẫn là chủ sở hữu hoặc không còn phiên nào bám vào cùng profileDir.
 */
function shouldCleanupProfileDirInFinally(currentSessionId, profileDir, activeSession = activeCaptureSession) {
    if (!activeSession)
        return true;
    if (activeSession.id === currentSessionId)
        return true;
    return activeSession.profileDir !== profileDir;
}
/**
 * Kiểm tra có tiến trình bắt Cookie nào đang chạy không
 */
function getActiveWebCaptureStatus() {
    if (!activeCaptureSession) {
        return { active: false };
    }
    return {
        active: true,
        targetEmail: activeCaptureSession.targetEmail,
        profileDir: activeCaptureSession.profileDir,
        startedAt: activeCaptureSession.startedAt,
        elapsedMs: Date.now() - activeCaptureSession.startedAt
    };
}
/**
 * Đảm bảo thư mục và các thư mục cha trong phạm vi ~/.switch-google thuộc quyền sở hữu của user desktop
 * khi daemon chạy dưới quyền root (MAC-24).
 */
function ensureOwnedDirectoryHierarchy(targetDir, stopAtRootDir, uid, gid) {
    fs_1.default.mkdirSync(targetDir, { recursive: true });
    if (!uid || !gid)
        return;
    const resolvedStop = path_1.default.resolve(stopAtRootDir);
    let cursor = path_1.default.resolve(targetDir);
    const dirsToCheck = [];
    while (cursor.startsWith(resolvedStop)) {
        dirsToCheck.push(cursor);
        if (cursor === resolvedStop)
            break;
        const parent = path_1.default.dirname(cursor);
        if (parent === cursor)
            break;
        cursor = parent;
    }
    // Đổi chủ sở hữu từ cha xuống con nếu đang thuộc root (uid === 0)
    for (const dir of dirsToCheck.reverse()) {
        try {
            const st = fs_1.default.statSync(dir);
            if (st.uid === 0) {
                fs_1.default.chownSync(dir, uid, gid);
            }
        }
        catch (_) { }
    }
}
/**
 * Lấy danh sách UID/GID của user desktop thật khi daemon đang chạy bằng root (LaunchDaemon trên macOS/Linux).
 * Dùng hoàn toàn execFileSync để chống Shell Injection (MAC-25).
 */
function resolveDesktopUserExec() {
    const homedir = os_1.default.homedir();
    if (process.platform === 'win32') {
        return { homedir };
    }
    const currentUid = typeof process.getuid === 'function' ? process.getuid() : -1;
    if (currentUid !== 0) {
        return { homedir };
    }
    // Daemon chạy với quyền root (ví dụ LaunchDaemon) -> tìm chủ sở hữu thư mục HOME hoặc console user
    try {
        if (process.platform === 'darwin') {
            const consoleUser = (0, child_process_1.execFileSync)('stat', ['-f', '%Su', '/dev/console'], {
                stdio: ['ignore', 'pipe', 'ignore']
            })
                .toString('utf8')
                .trim();
            if (consoleUser && consoleUser !== 'root' && consoleUser !== 'loginwindow') {
                const uid = parseInt((0, child_process_1.execFileSync)('id', ['-u', consoleUser], { stdio: ['ignore', 'pipe', 'ignore'] })
                    .toString('utf8')
                    .trim(), 10);
                const gid = parseInt((0, child_process_1.execFileSync)('id', ['-g', consoleUser], { stdio: ['ignore', 'pipe', 'ignore'] })
                    .toString('utf8')
                    .trim(), 10);
                const userHome = `/Users/${consoleUser}`;
                if (!Number.isNaN(uid) && !Number.isNaN(gid)) {
                    return { uid, gid, username: consoleUser, homedir: fs_1.default.existsSync(userHome) ? userHome : homedir };
                }
            }
        }
        const stat = fs_1.default.statSync(homedir);
        if (stat.uid > 0) {
            return { uid: stat.uid, gid: stat.gid, homedir };
        }
    }
    catch (_) { }
    return { homedir };
}
/**
 * Dọn sạch các tiến trình Chrome CDP mồ côi đang bám vào profileDir và xóa file lock tạm (MAC-25, MAC-26).
 * Dùng hoàn toàn execFileSync để chống Shell Injection.
 */
function cleanupOrphanAuthChrome(profileDir, options) {
    const platform = options?.platform || process.platform;
    let killedProcesses = false;
    const removedLockFiles = [];
    try {
        if (platform === 'darwin' || platform === 'linux') {
            const pattern = `--user-data-dir=${profileDir}`;
            if (options?.pkillRunner) {
                options.pkillRunner(pattern);
                killedProcesses = true;
            }
            else {
                (0, child_process_1.execFileSync)('pkill', ['-f', pattern], { stdio: 'ignore' });
                killedProcesses = true;
            }
        }
    }
    catch (_) {
        // pkill trả về exit code 1 nếu không có tiến trình khớp — hoàn toàn bình thường
    }
    try {
        const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort'];
        for (const f of lockFiles) {
            const p = path_1.default.join(profileDir, f);
            if (fs_1.default.existsSync(p)) {
                try {
                    fs_1.default.unlinkSync(p);
                    removedLockFiles.push(f);
                }
                catch (_) { }
            }
        }
    }
    catch (_) { }
    return { killedProcesses, removedLockFiles };
}
/**
 * Quét dọn tất cả các thư mục chrome_auth_profile* mồ côi (kể cả legacy chrome_auth_profile và chrome_auth_profiles/*)
 */
function cleanupAllOrphanAuthProfiles(baseHomeDir, options) {
    const home = baseHomeDir || resolveDesktopUserExec().homedir;
    const cleanedDirs = [];
    const legacyDir = path_1.default.join(home, '.switch-google', 'chrome_auth_profile');
    const profilesRoot = path_1.default.join(home, '.switch-google', 'chrome_auth_profiles');
    if (fs_1.default.existsSync(legacyDir)) {
        cleanupOrphanAuthChrome(legacyDir, options);
        cleanedDirs.push(legacyDir);
    }
    if (fs_1.default.existsSync(profilesRoot)) {
        try {
            const entries = fs_1.default.readdirSync(profilesRoot, { withFileTypes: true });
            for (const entry of entries) {
                if (!entry.isDirectory())
                    continue;
                const fullDir = path_1.default.join(profilesRoot, entry.name);
                cleanupOrphanAuthChrome(fullDir, options);
                cleanedDirs.push(fullDir);
            }
        }
        catch (_) { }
    }
    return cleanedDirs;
}
/**
 * Buộc dừng và dọn dẹp tiến trình bắt Cookie hiện tại (hoặc quét dọn Chrome mồ côi nếu không còn session trong RAM)
 * Đáp ứng BUG-01 & MAC-26.
 */
function cancelActiveWebCapture(reason = 'Đã hủy phiên đăng nhập cũ để khởi chạy phiên mới.', options) {
    const session = activeCaptureSession;
    if (!session) {
        // Ngay cả khi activeCaptureSession === null, vẫn quét dọn các Chrome/lock mồ côi an toàn
        const cleaned = cleanupAllOrphanAuthProfiles(options?.baseHomeDir, {
            platform: options?.platform,
            pkillRunner: options?.pkillRunner
        });
        return cleaned.length > 0;
    }
    session.aborted = true;
    session.abortReason = reason;
    try {
        if (session.cdpClient) {
            // Gửi Browser.close không block trước khi đóng kết nối CDP để đóng sạch cửa sổ Chrome con dưới UID 501
            try {
                void Promise.resolve(session.cdpClient.send('Browser.close')).catch(() => { });
            }
            catch (_) { }
            session.cdpClient.close();
        }
    }
    catch (_) { }
    try {
        const proc = session.browserProcess;
        if (proc && !proc.killed) {
            if ((options?.platform || process.platform) === 'win32' && proc.pid) {
                try {
                    (0, child_process_1.execFileSync)('taskkill', ['/F', '/T', '/PID', String(proc.pid)], {
                        windowsHide: true,
                        stdio: 'ignore'
                    });
                }
                catch (_) { }
            }
            else if (proc.pid) {
                try {
                    process.kill(-proc.pid, 'SIGTERM');
                }
                catch (_) {
                    try {
                        proc.kill('SIGTERM');
                    }
                    catch (_) { }
                }
            }
            else {
                proc.kill('SIGTERM');
            }
        }
    }
    catch (_) { }
    // BUG-01: Dọn sạch tiến trình Chrome con chạy dưới UID user desktop và file lock của đúng profileDir
    if (session.profileDir) {
        cleanupOrphanAuthChrome(session.profileDir, {
            platform: options?.platform,
            pkillRunner: options?.pkillRunner
        });
    }
    if (activeCaptureSession && activeCaptureSession.id === session.id) {
        activeCaptureSession = null;
    }
    return true;
}
/**
 * Đăng nhập tự động vào Gemini Web qua Chrome CDP:
 * 1. Khởi chạy Chrome dưới đúng user desktop (KHÔNG dùng --no-sandbox / --disable-gpu / automation flags)
 *    với profile bền vững ~/.switch-google/chrome_auth_profile để vượt qua Google anti-automation check
 * 2. Mở sẵn trang gemini.google.com để người dùng đăng nhập bằng Google
 * 3. Tự động lắng nghe Cookie `__Secure-1PSID` và `__Secure-1PSIDTS`
 * 4. Tự động lấy email và xác thực SNlM0e token
 * 5. Tự đóng browser an toàn (giữ lại profile bền vững) và trả về WebAuthResult
 */
async function autoCaptureGeminiWebSession(timeoutMs = 180000, targetEmail, options) {
    const chromePath = findChromiumExecutable();
    if (!chromePath) {
        throw new Error('Không tìm thấy Google Chrome hoặc trình duyệt Chromium trên máy để tự động đăng nhập.');
    }
    // Nếu đang có phiên cũ bị kẹt hoặc user yêu cầu forceRestart, dọn sạch phiên cũ trước khi mở mới
    if (activeCaptureSession) {
        const elapsed = Date.now() - activeCaptureSession.startedAt;
        const isStale = elapsed > 185000 || !activeCaptureSession.browserProcess || activeCaptureSession.browserProcess.killed;
        if (options?.forceRestart || isStale) {
            cancelActiveWebCapture('Phiên đăng nhập trước đã được dọn dẹp để mở phiên mới.');
            await new Promise((r) => setTimeout(r, 350));
        }
        else {
            throw new Error('Đang có một tiến trình đăng nhập Web Mode khác đang mở. Vui lòng hoàn tất hoặc bấm "Hủy & Mở Lại".');
        }
    }
    const desktopUser = resolveDesktopUserExec();
    const switchGoogleRoot = path_1.default.join(desktopUser.homedir, '.switch-google');
    const profileDir = getIsolatedAuthProfileDir(targetEmail, desktopUser.homedir);
    ensureOwnedDirectoryHierarchy(profileDir, switchGoogleRoot, desktopUser.uid, desktopUser.gid);
    // Dọn Chrome CDP mồ côi nếu còn sót từ lần crash trước
    cleanupOrphanAuthChrome(profileDir);
    const session = {
        id: `webcap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        targetEmail,
        profileDir,
        startedAt: Date.now(),
        browserProcess: null,
        cdpClient: null,
        aborted: false
    };
    activeCaptureSession = session;
    let browserProcess = null;
    let cdpClient = null;
    let cdpPort = 0;
    try {
        const startUrl = targetEmail && targetEmail.includes('@')
            ? `https://accounts.google.com/ServiceLogin?Email=${encodeURIComponent(targetEmail)}&continue=https://gemini.google.com/app`
            : 'https://gemini.google.com/app';
        // CHỐNG CHẶN "Trình duyệt hoặc ứng dụng này có thể không an toàn" của Google (MAC-25):
        // - KHÔNG truyền --no-sandbox, --disable-setuid-sandbox, --disable-gpu, --exclude-switches=enable-automation, --disable-infobars
        // - Chỉ bật --disable-blink-features=AutomationControlled để navigator.webdriver = false
        // - Dùng profile cô lập theo từng email có quyền user desktop thật (không chạy Chrome bằng root)
        const runningAsRootWithoutDrop = process.platform === 'linux' &&
            typeof process.getuid === 'function' &&
            process.getuid() === 0 &&
            !desktopUser.uid;
        const launchArgs = buildChromeLaunchArgs(profileDir, startUrl, {
            platform: process.platform,
            isRootWithoutDrop: runningAsRootWithoutDrop
        });
        let spawnError = null;
        const isDarwinRoot = process.platform === 'darwin' &&
            typeof process.getuid === 'function' &&
            process.getuid() === 0 &&
            desktopUser.uid &&
            desktopUser.username;
        if (isDarwinRoot) {
            // Trên macOS khi daemon chạy dưới LaunchDaemon (root), dùng `launchctl asuser <uid> sudo -n -H -u <user>`
            // để mở Chrome trong đúng Aqua GUI session của user (non-interactive, đúng HOME, không cần --no-sandbox)
            browserProcess = (0, child_process_1.spawn)('launchctl', ['asuser', String(desktopUser.uid), 'sudo', '-n', '-H', '-u', desktopUser.username, chromePath, ...launchArgs], {
                detached: true,
                stdio: 'ignore',
                env: {
                    ...process.env,
                    HOME: desktopUser.homedir,
                    USER: desktopUser.username
                }
            });
        }
        else {
            const spawnOpts = {
                detached: process.platform !== 'win32',
                stdio: 'ignore',
                env: {
                    ...process.env,
                    HOME: desktopUser.homedir
                }
            };
            if (desktopUser.uid && desktopUser.gid) {
                spawnOpts.uid = desktopUser.uid;
                spawnOpts.gid = desktopUser.gid;
            }
            browserProcess = (0, child_process_1.spawn)(chromePath, launchArgs, spawnOpts);
        }
        session.browserProcess = browserProcess;
        browserProcess.on('error', (err) => {
            spawnError = err;
        });
        if (os_1.default.platform() === 'darwin') {
            try {
                if (isDarwinRoot) {
                    (0, child_process_1.execFile)('launchctl', [
                        'asuser',
                        String(desktopUser.uid),
                        'sudo',
                        '-n',
                        '-H',
                        '-u',
                        desktopUser.username,
                        'osascript',
                        '-e',
                        'tell application "Google Chrome" to activate'
                    ], () => { });
                }
                else {
                    (0, child_process_1.execFile)('osascript', ['-e', 'tell application "Google Chrome" to activate'], () => { });
                }
            }
            catch (_) { }
        }
        // Chờ CDP server sẵn sàng: Đọc trực tiếp cổng và wsUrl từ file DevToolsActivePort được Chromium tạo tự động
        let wsUrl = null;
        const activePortFile = path_1.default.join(profileDir, 'DevToolsActivePort');
        const startWait = Date.now();
        while (Date.now() - startWait < 18000) {
            if (session.aborted) {
                throw new Error(session.abortReason || 'Phiên đăng nhập đã bị hủy.');
            }
            if (spawnError) {
                throw new Error(`Không thể khởi động trình duyệt: ${spawnError?.message || spawnError}`);
            }
            // 1. Đọc file DevToolsActivePort do chính Chromium ghi ra khi bind thành công
            if (fs_1.default.existsSync(activePortFile)) {
                try {
                    const content = fs_1.default.readFileSync(activePortFile, 'utf8').trim().split('\n');
                    const portNum = parseInt(content[0], 10);
                    const wsPath = (content[1] || '').trim();
                    if (portNum > 0 && wsPath) {
                        cdpPort = portNum;
                        wsUrl = `ws://127.0.0.1:${portNum}${wsPath}`;
                        break;
                    }
                }
                catch (_) { }
            }
            // 2. Dự phòng: Thăm dò endpoint HTTP nếu cdpPort đã được xác định
            if (cdpPort > 0 && !wsUrl) {
                try {
                    const json = await new Promise((resolve, reject) => {
                        const req = http_1.default.get(`http://127.0.0.1:${cdpPort}/json/version`, (res) => {
                            let data = '';
                            res.on('data', (d) => (data += d));
                            res.on('end', () => {
                                try {
                                    resolve(JSON.parse(data));
                                }
                                catch (e) {
                                    reject(e);
                                }
                            });
                        });
                        req.on('error', reject);
                        req.setTimeout(800, () => req.destroy());
                    });
                    if (json && json.webSocketDebuggerUrl) {
                        wsUrl = json.webSocketDebuggerUrl;
                        break;
                    }
                }
                catch (_) { }
            }
            await new Promise((r) => setTimeout(r, 100));
        }
        if (!wsUrl || cdpPort === 0) {
            if (browserProcess.exitCode !== null && browserProcess.exitCode !== 0) {
                throw new Error(`Trình duyệt kết thúc bất thường với mã lỗi ${browserProcess.exitCode}. Vui lòng kiểm tra quyền hạn.`);
            }
            throw new Error(`Không thể kết nối Chrome DevTools Protocol (quá thời gian chờ 15s).`);
        }
        // Kết nối WebSocket CDP qua wrapper tương thích đa phiên bản
        cdpClient = await connectCdp(wsUrl);
        session.cdpClient = cdpClient;
        // Bật Network & Storage nếu hỗ trợ
        try {
            await cdpClient.send('Storage.enable');
        }
        catch (_) { }
        try {
            await cdpClient.send('Network.enable');
        }
        catch (_) { }
        // Polling lấy Cookie của gemini.google.com & google.com
        const startTime = Date.now();
        let detectedCookies = {};
        let detectedEmail = '';
        // Ẩn navigator.webdriver trên mọi target/document mới để Google Accounts không nhận diện là trình duyệt tự động
        try {
            const initialTargets = await new Promise((resTargets) => {
                const req = http_1.default.get(`http://127.0.0.1:${cdpPort}/json/list`, (res) => {
                    let data = '';
                    res.on('data', (d) => (data += d));
                    res.on('end', () => {
                        try {
                            resTargets(JSON.parse(data));
                        }
                        catch (_) {
                            resTargets([]);
                        }
                    });
                });
                req.on('error', () => resTargets([]));
                req.setTimeout(800, () => req.destroy());
            });
            for (const t of initialTargets) {
                if (t.type === 'page' && t.webSocketDebuggerUrl) {
                    let initCdp = null;
                    try {
                        initCdp = await connectCdp(t.webSocketDebuggerUrl);
                        await initCdp.send('Page.addScriptToEvaluateOnNewDocument', {
                            source: `Object.defineProperty(navigator, 'webdriver', { get: () => undefined });`
                        });
                    }
                    catch (_) {
                    }
                    finally {
                        if (initCdp)
                            try {
                                initCdp.close();
                            }
                            catch (_) { }
                    }
                }
            }
        }
        catch (_) { }
        while (Date.now() - startTime < timeoutMs) {
            if (session.aborted) {
                throw new Error(session.abortReason || 'Phiên đăng nhập đã bị hủy.');
            }
            // 1. Kiểm tra tiến trình browser còn sống không
            // Trên Windows/macOS, launcher process (launchctl) thường tự exit với code 0 nhưng Chrome vẫn chạy ngầm qua CDP port.
            // Chỉ coi là đã đóng nếu không còn kết nối được tới CDP port.
            if (browserProcess.killed) {
                throw new Error('Người dùng đã đóng cửa sổ trình duyệt trước khi hoàn tất đăng nhập.');
            }
            if (browserProcess.exitCode !== null) {
                const cdpStillAlive = await isCdpAlive(cdpPort);
                if (!cdpStillAlive) {
                    throw new Error('Người dùng đã đóng cửa sổ trình duyệt trước khi hoàn tất đăng nhập.');
                }
            }
            // 2. Lấy toàn bộ cookies từ Chrome CDP (Sử dụng Storage.getCookies chuẩn trên Browser Target, fallback Network.getAllCookies)
            try {
                const storageRes = await cdpClient.send('Storage.getCookies');
                if (storageRes && Array.isArray(storageRes.cookies)) {
                    for (const c of storageRes.cookies) {
                        if (c.domain && (c.domain.includes('google.com') || c.domain.includes('google'))) {
                            detectedCookies[c.name] = c.value;
                        }
                    }
                }
            }
            catch (_) {
                try {
                    const cookiesRes = await cdpClient.send('Network.getAllCookies');
                    if (cookiesRes && Array.isArray(cookiesRes.cookies)) {
                        for (const c of cookiesRes.cookies) {
                            if (c.domain && (c.domain.includes('google.com') || c.domain.includes('google'))) {
                                detectedCookies[c.name] = c.value;
                            }
                        }
                    }
                }
                catch (_) { }
            }
            // 3. Phương thức 1 (Tối ưu nhất): Đọc trực tiếp SNlM0e token, Email và Cookie từ tab Gemini đang mở
            let inPageSn = '';
            let isGeminiUrlActive = false;
            try {
                const pageTargets = await new Promise((resTargets) => {
                    const req = http_1.default.get(`http://127.0.0.1:${cdpPort}/json/list`, (res) => {
                        let data = '';
                        res.on('data', (d) => (data += d));
                        res.on('end', () => {
                            try {
                                resTargets(JSON.parse(data));
                            }
                            catch (_) {
                                resTargets([]);
                            }
                        });
                    });
                    req.on('error', () => resTargets([]));
                    req.setTimeout(800, () => req.destroy());
                });
                const geminiTab = pageTargets.find((t) => t.type === 'page' && t.url && t.url.includes('gemini.google.com'));
                if (geminiTab) {
                    isGeminiUrlActive = true;
                }
                if (geminiTab && geminiTab.webSocketDebuggerUrl) {
                    let pageCdp = null;
                    try {
                        pageCdp = await connectCdp(geminiTab.webSocketDebuggerUrl);
                        // Bổ sung đọc cookies từ Page Target để dự phòng tối đa
                        try {
                            const pageCookies = await pageCdp.send('Network.getCookies', {
                                urls: ['https://gemini.google.com', 'https://accounts.google.com', 'https://google.com']
                            });
                            if (pageCookies && Array.isArray(pageCookies.cookies)) {
                                for (const c of pageCookies.cookies) {
                                    if (c.domain && (c.domain.includes('google.com') || c.domain.includes('google'))) {
                                        detectedCookies[c.name] = c.value;
                                    }
                                }
                            }
                        }
                        catch (_) { }
                        const evalRes = await pageCdp.send('Runtime.evaluate', {
                            expression: `(() => {
                try {
                  const wiz = (window && window.WIZ_global_data) || {};
                  let sn = wiz.SNlM0e || "";
                  if (!sn) {
                    const scripts = document.querySelectorAll('script');
                    for (const s of scripts) {
                      const text = s.textContent || "";
                      if (text.includes('SNlM0e') || text.includes('thykhd')) {
                        const m = text.match(/"SNlM0e":"(.*?)"/) || text.match(/"thykhd":"(.*?)"/);
                        if (m && m[1]) { sn = m[1]; break; }
                      }
                    }
                  }

                  let email = "";
                  try {
                    const accountBtn = document.querySelector('button[aria-label*="@"], a[aria-label*="@"], [data-email], img[alt*="@"]');
                    if (accountBtn) {
                      const rawText = accountBtn.getAttribute('aria-label') || accountBtn.getAttribute('data-email') || accountBtn.getAttribute('alt') || '';
                      const m = rawText.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})/i);
                      if (m) email = m[1];
                    }
                    if (!email) {
                      const scripts = document.querySelectorAll('script');
                      for (const s of scripts) {
                        const rawScript = s.textContent || "";
                        if (rawScript.includes('@gmail.com') || rawScript.includes('@googlemail.com')) {
                          const normalizedScript = rawScript.replace(/\\+u003d/gi, '=').replace(/%3d/gi, '=');
                          const m = normalizedScript.match(/([a-zA-Z0-9._%+-]+@(gmail|googlemail)\\.[a-zA-Z]{2,})/i);
                          if (m && m[1]) { email = m[1].replace(/^(?:u003d)+/i, ''); break; }
                        }
                      }
                    }
                  } catch (_) {}

                  return JSON.stringify({ sn, email, url: window.location.href, docCookie: document.cookie || "" });
                } catch (e) {
                  return JSON.stringify({ error: e.message });
                }
              })()`,
                            returnByValue: true
                        });
                        if (evalRes && evalRes.result && evalRes.result.value) {
                            const info = JSON.parse(evalRes.result.value);
                            if (info && info.sn) {
                                inPageSn = info.sn;
                            }
                            if (info && info.email && !detectedEmail) {
                                detectedEmail = sanitizeExtractedEmail(info.email) || info.email;
                            }
                            if (info && info.docCookie) {
                                const parts = info.docCookie.split(';');
                                for (const p of parts) {
                                    const eq = p.indexOf('=');
                                    if (eq > 0) {
                                        const k = p.slice(0, eq).trim();
                                        const v = p.slice(eq + 1).trim();
                                        if (k && v)
                                            detectedCookies[k] = v;
                                    }
                                }
                            }
                        }
                    }
                    catch (_) {
                    }
                    finally {
                        if (pageCdp) {
                            try {
                                pageCdp.close();
                            }
                            catch (_) { }
                        }
                    }
                }
            }
            catch (_) { }
            // 4. Kiểm tra điều kiện hoàn tất phiên (Session Completion Gate):
            // - Đã có SID hoặc __Secure-1PSID hoặc __Secure-3PSID
            // - Đã điều hướng vào gemini.google.com
            // - Đã lấy được SNlM0e HOẶC đã có __Secure-1PSIDTS
            const sid = detectedCookies['__Secure-1PSID'] || detectedCookies['__Secure-3PSID'] || detectedCookies['SID'];
            const sidts = detectedCookies['__Secure-1PSIDTS'] || detectedCookies['__Secure-3PSIDTS'];
            if (sid && (isGeminiUrlActive || sidts || inPageSn)) {
                // Chuẩn hóa chuỗi cookie
                const cookieString = Object.entries(detectedCookies)
                    .map(([k, v]) => `${k}=${v}`)
                    .join('; ');
                let finalSnlm0e = inPageSn;
                // Nếu trong trang chưa lấy được, thử fallback qua getSNlM0eToken
                if (!finalSnlm0e) {
                    try {
                        finalSnlm0e = await (0, geminiWebClient_1.getSNlM0eToken)(cookieString);
                    }
                    catch (_) { }
                }
                // Nếu đã có SNlM0e hoặc có cả SIDTS, hoặc đã ở trên trang gemini.google.com
                if (finalSnlm0e || sidts || isGeminiUrlActive) {
                    // Lấy email thông qua trang account Google nếu chưa có
                    if (!detectedEmail) {
                        try {
                            const targets = await cdpClient.send('Target.getTargets');
                            if (targets && Array.isArray(targets.targetInfos)) {
                                const geminiTarget = targets.targetInfos.find((t) => t.url && t.url.includes('google.com'));
                                if (geminiTarget && geminiTarget.title) {
                                    const emailMatch = geminiTarget.title.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
                                    if (emailMatch) {
                                        detectedEmail = emailMatch[1];
                                    }
                                }
                            }
                        }
                        catch (_) { }
                    }
                    // MAC-24: Chống nhiễm chéo Cookie giữa tài khoản A và B
                    const emailMatchCheck = evaluateCapturedEmailMatch(detectedEmail, targetEmail);
                    if (!emailMatchCheck.matched) {
                        // Email đang đăng nhập trong cửa sổ Chrome khác targetEmail -> không vội chốt nhầm, chờ user chuyển đúng tài khoản
                        detectedEmail = '';
                        await new Promise((r) => setTimeout(r, 1000));
                        continue;
                    }
                    if (!detectedEmail && targetEmail) {
                        detectedEmail = targetEmail;
                    }
                    if (!detectedEmail) {
                        detectedEmail = `gemini-web-${Date.now().toString(36)}@gmail.com`;
                    }
                    return {
                        email: detectedEmail,
                        cookies: cookieString,
                        snlm0e: finalSnlm0e || ''
                    };
                }
            }
            await new Promise((r) => setTimeout(r, 1000));
        }
        throw new Error('Hết thời gian chờ đăng nhập Google Gemini (3 phút). Nếu Google báo "Trình duyệt có thể không an toàn", hãy dùng Cách 2 (Dán Cookie từ Chrome thường).');
    }
    finally {
        const canCleanupProfileDir = shouldCleanupProfileDirInFinally(session.id, profileDir);
        // Giải phóng lock phiên hiện tại trước tiên để các lần gọi kế tiếp không bao giờ bị kẹt 409
        if (activeCaptureSession && activeCaptureSession.id === session.id) {
            activeCaptureSession = null;
        }
        // Dọn dẹp kết nối CDP và đóng Chrome an toàn (GIỮ LẠI profileDir bền vững để duy trì trust score)
        try {
            if (cdpClient) {
                try {
                    await Promise.race([
                        cdpClient.send('Browser.close'),
                        new Promise((r) => setTimeout(r, 800))
                    ]);
                }
                catch (_) { }
                cdpClient.close();
            }
        }
        catch (_) { }
        try {
            if (browserProcess && !browserProcess.killed) {
                if (process.platform === 'win32' && browserProcess.pid) {
                    try {
                        (0, child_process_1.execFileSync)('taskkill', ['/F', '/T', '/PID', String(browserProcess.pid)], {
                            windowsHide: true,
                            stdio: 'ignore'
                        });
                    }
                    catch (_) { }
                }
                else if (browserProcess.pid) {
                    try {
                        process.kill(-browserProcess.pid, 'SIGTERM');
                    }
                    catch (_) {
                        try {
                            browserProcess.kill('SIGTERM');
                        }
                        catch (_) { }
                    }
                }
                else {
                    browserProcess.kill('SIGTERM');
                }
            }
        }
        catch (_) { }
        // MAC-26 Race Guard: Chỉ dọn tiến trình bám vào profileDir nếu chưa có phiên mới chạy trên cùng profileDir
        if (canCleanupProfileDir) {
            cleanupOrphanAuthChrome(profileDir);
        }
    }
}
/* ========================================================================== */
/* DeepSeek Web — đăng nhập bằng tài khoản web (không dùng API key)            */
/* ========================================================================== */
exports.DEEPSEEK_WEB_START_URL = 'https://chat.deepseek.com/';
var deepseekWebClient_1 = require("./deepseekWebClient");
Object.defineProperty(exports, "DEEPSEEK_SESSION_COOKIE_NAME", { enumerable: true, get: function () { return deepseekWebClient_1.DEEPSEEK_SESSION_COOKIE_NAME; } });
const deepseekWebClient_2 = require("./deepseekWebClient");
/** Cookie thuộc DeepSeek (chat.deepseek.com / .deepseek.com). */
function isDeepSeekCookieDomain(domain) {
    if (!domain)
        return false;
    return domain === 'deepseek.com' || domain.endsWith('.deepseek.com');
}
function httpGetJson(url, timeoutMs = 900) {
    return new Promise((resolve) => {
        const req = http_1.default.get(url, (res) => {
            let data = '';
            res.on('data', (d) => (data += d));
            res.on('end', () => {
                try {
                    resolve(JSON.parse(data));
                }
                catch (_) {
                    resolve(null);
                }
            });
        });
        req.on('error', () => resolve(null));
        req.setTimeout(timeoutMs, () => {
            req.destroy();
            resolve(null);
        });
    });
}
/** Script đọc `localStorage.userToken` (Bearer web) + email hiển thị trên trang. */
function buildDeepSeekTokenExtractionScript() {
    return `(() => {
    try {
      let token = '';
      try { token = localStorage.getItem('userToken') || ''; } catch (_) {}
      if (!token) {
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i) || '';
            if (/usertoken|user_token|access_token/i.test(k)) {
              const v = localStorage.getItem(k) || '';
              if (v) { token = v; break; }
            }
          }
        } catch (_) {}
      }
      let email = '';
      try {
        const text = document.body ? document.body.innerText || '' : '';
        const m = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}/);
        if (m) email = m[0];
      } catch (_) {}
      // DeepSeek lưu userToken dạng wrapper JSON: {"value":"<jwt>"|null,"__version":"0"}
      // value = null nghĩa là KHÁCH chưa đăng nhập -> phải trả rỗng, tránh lọt cổng kiểm tra.
      let rawToken = token;
      try {
        if (rawToken && (rawToken.charAt(0) === '{' || rawToken.charAt(0) === '"')) {
          const parsedTk = JSON.parse(rawToken);
          if (typeof parsedTk === 'string') rawToken = parsedTk;
          else if (parsedTk && typeof parsedTk === 'object') {
            const v = parsedTk.value || parsedTk.token || parsedTk.access_token || '';
            rawToken = typeof v === 'string' ? v : '';
          }
        }
      } catch (_) {}
      rawToken = (rawToken || '').trim();
      if (rawToken.indexOf('{') === 0) rawToken = '';
      return JSON.stringify({ token: rawToken, email, url: window.location.href });
    } catch (e) {
      return JSON.stringify({ token: '', email: '', error: String(e && e.message) });
    }
  })()`;
}
/**
 * Mở Chrome CDP cô lập, chờ user đăng nhập chat.deepseek.com, rồi bắt:
 *   - cookie domain deepseek.com (bắt buộc có `ds_session_id`)
 *   - `localStorage.userToken` (Bearer cho API web)
 *
 * Không sửa đổi hành vi `autoCaptureGeminiWebSession`; dùng chung
 * activeCaptureSession (nên Huỷ/Mở Lại áp dụng cho cả 2 provider).
 */
async function autoCaptureDeepSeekWebSession(timeoutMs = 180000, accountKey, options) {
    const chromePath = findChromiumExecutable();
    if (!chromePath) {
        throw new Error('Không tìm thấy Google Chrome hoặc trình duyệt Chromium trên máy để tự động đăng nhập.');
    }
    if (activeCaptureSession) {
        const elapsed = Date.now() - activeCaptureSession.startedAt;
        const isStale = elapsed > 185000 || !activeCaptureSession.browserProcess || activeCaptureSession.browserProcess.killed;
        if (options?.forceRestart || isStale) {
            cancelActiveWebCapture('Phiên đăng nhập trước đã được dọn dẹp để mở phiên mới.');
            await new Promise((r) => setTimeout(r, 350));
        }
        else {
            throw new Error('Đang có một tiến trình đăng nhập Web Mode khác đang mở. Vui lòng hoàn tất hoặc bấm "Hủy & Mở Lại".');
        }
    }
    const desktopUser = resolveDesktopUserExec();
    const switchGoogleRoot = path_1.default.join(desktopUser.homedir, '.switch-google');
    const profileDir = getDeepSeekAuthProfileDir(accountKey, desktopUser.homedir);
    ensureOwnedDirectoryHierarchy(profileDir, switchGoogleRoot, desktopUser.uid, desktopUser.gid);
    cleanupOrphanAuthChrome(profileDir);
    const session = {
        id: `dscap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        targetEmail: accountKey,
        profileDir,
        startedAt: Date.now(),
        browserProcess: null,
        cdpClient: null,
        aborted: false,
    };
    activeCaptureSession = session;
    let browserProcess = null;
    let cdpClient = null;
    let cdpPort = 0;
    try {
        const runningAsRootWithoutDrop = process.platform === 'linux' &&
            typeof process.getuid === 'function' &&
            process.getuid() === 0 &&
            !desktopUser.uid;
        const launchArgs = buildChromeLaunchArgs(profileDir, exports.DEEPSEEK_WEB_START_URL, {
            platform: process.platform,
            isRootWithoutDrop: runningAsRootWithoutDrop,
        });
        const isDarwinRoot = process.platform === 'darwin' &&
            typeof process.getuid === 'function' &&
            process.getuid() === 0 &&
            !!desktopUser.uid &&
            !!desktopUser.username;
        let spawnError = null;
        if (isDarwinRoot) {
            browserProcess = (0, child_process_1.spawn)('launchctl', ['asuser', String(desktopUser.uid), 'sudo', '-n', '-H', '-u', desktopUser.username, chromePath, ...launchArgs], {
                detached: true,
                stdio: 'ignore',
                env: { ...process.env, HOME: desktopUser.homedir, USER: desktopUser.username },
            });
        }
        else {
            const spawnOpts = {
                detached: process.platform !== 'win32',
                stdio: 'ignore',
                env: { ...process.env, HOME: desktopUser.homedir },
            };
            if (desktopUser.uid && desktopUser.gid) {
                spawnOpts.uid = desktopUser.uid;
                spawnOpts.gid = desktopUser.gid;
            }
            browserProcess = (0, child_process_1.spawn)(chromePath, launchArgs, spawnOpts);
        }
        session.browserProcess = browserProcess;
        browserProcess.on('error', (err) => {
            spawnError = err;
        });
        if (os_1.default.platform() === 'darwin') {
            try {
                (0, child_process_1.execFile)('osascript', ['-e', 'tell application "Google Chrome" to activate'], () => { });
            }
            catch (_) { }
        }
        let wsUrl = null;
        const activePortFile = path_1.default.join(profileDir, 'DevToolsActivePort');
        const startWait = Date.now();
        while (Date.now() - startWait < 18000) {
            if (session.aborted)
                throw new Error(session.abortReason || 'Phiên đăng nhập đã bị hủy.');
            if (spawnError)
                throw new Error(`Không thể khởi động trình duyệt: ${spawnError?.message || spawnError}`);
            if (fs_1.default.existsSync(activePortFile)) {
                try {
                    const content = fs_1.default.readFileSync(activePortFile, 'utf8').trim().split('\n');
                    const portNum = parseInt(content[0], 10);
                    const wsPath = (content[1] || '').trim();
                    if (portNum > 0 && wsPath) {
                        cdpPort = portNum;
                        wsUrl = `ws://127.0.0.1:${portNum}${wsPath}`;
                        break;
                    }
                }
                catch (_) { }
            }
            await new Promise((r) => setTimeout(r, 100));
        }
        if (!wsUrl || cdpPort === 0) {
            throw new Error('Không thể kết nối Chrome DevTools Protocol (quá thời gian chờ 15s).');
        }
        cdpClient = await connectCdp(wsUrl);
        session.cdpClient = cdpClient;
        try {
            await cdpClient.send('Storage.enable');
        }
        catch (_) { }
        try {
            await cdpClient.send('Network.enable');
        }
        catch (_) { }
        const startTime = Date.now();
        const detectedCookies = {};
        let detectedEmail = '';
        let detectedToken = '';
        let lastVerifiedToken = '';
        let lastVerifyAt = 0;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        while (Date.now() - startTime < timeoutMs) {
            if (session.aborted)
                throw new Error(session.abortReason || 'Phiên đăng nhập đã bị hủy.');
            if (browserProcess.killed) {
                throw new Error('Người dùng đã đóng cửa sổ trình duyệt trước khi hoàn tất đăng nhập.');
            }
            if (browserProcess.exitCode !== null) {
                const cdpStillAlive = await isCdpAlive(cdpPort);
                if (!cdpStillAlive) {
                    throw new Error('Người dùng đã đóng cửa sổ trình duyệt trước khi hoàn tất đăng nhập.');
                }
            }
            // 1. Cookie qua Storage/Network domain-level
            try {
                const storageRes = await cdpClient.send('Storage.getCookies');
                if (storageRes && Array.isArray(storageRes.cookies)) {
                    for (const c of storageRes.cookies) {
                        if (isDeepSeekCookieDomain(c.domain))
                            detectedCookies[c.name] = c.value;
                    }
                }
            }
            catch (_) {
                try {
                    const cookiesRes = await cdpClient.send('Network.getAllCookies');
                    if (cookiesRes && Array.isArray(cookiesRes.cookies)) {
                        for (const c of cookiesRes.cookies) {
                            if (isDeepSeekCookieDomain(c.domain))
                                detectedCookies[c.name] = c.value;
                        }
                    }
                }
                catch (_) { }
            }
            // 2. Đọc userToken trong tab chat.deepseek.com
            try {
                const pageTargets = (await httpGetJson(`http://127.0.0.1:${cdpPort}/json/list`)) || [];
                const dsTab = pageTargets.find((t) => t.type === 'page' && t.url && t.url.includes('deepseek.com'));
                if (dsTab && dsTab.webSocketDebuggerUrl) {
                    let pageCdp = null;
                    try {
                        pageCdp = await connectCdp(dsTab.webSocketDebuggerUrl);
                        try {
                            const pageCookies = await pageCdp.send('Network.getCookies', {
                                urls: ['https://chat.deepseek.com', 'https://deepseek.com'],
                            });
                            if (pageCookies && Array.isArray(pageCookies.cookies)) {
                                for (const c of pageCookies.cookies) {
                                    if (isDeepSeekCookieDomain(c.domain))
                                        detectedCookies[c.name] = c.value;
                                }
                            }
                        }
                        catch (_) { }
                        const evalRes = await pageCdp.send('Runtime.evaluate', {
                            expression: buildDeepSeekTokenExtractionScript(),
                            returnByValue: true,
                        });
                        const rawValue = evalRes && evalRes.result ? evalRes.result.value : '';
                        if (typeof rawValue === 'string' && rawValue) {
                            try {
                                const info = JSON.parse(rawValue);
                                if (info && typeof info.token === 'string' && info.token.trim()) {
                                    detectedToken = info.token.trim();
                                }
                                if (info && info.email && !detectedEmail) {
                                    detectedEmail = sanitizeExtractedEmail(info.email) || String(info.email).trim();
                                }
                            }
                            catch (_) { }
                        }
                    }
                    catch (_) {
                    }
                    finally {
                        if (pageCdp) {
                            try {
                                pageCdp.close();
                            }
                            catch (_) { }
                        }
                    }
                }
            }
            catch (_) { }
            // 3. Cổng hoàn tất: có ds_session_id + userToken ĐÃ ĐĂNG NHẬP THẬT (không phải token khách)
            const sessionCookie = detectedCookies[deepseekWebClient_2.DEEPSEEK_SESSION_COOKIE_NAME];
            const realToken = (0, deepseekWebClient_2.unwrapDeepSeekUserToken)(detectedToken);
            // Token khách của DeepSeek là wrapper {"value":null,...} -> unwrap ra rỗng.
            // Token thật là JWT dài, nên chặn thêm ngưỡng độ dài để tránh mọi biến thể guest.
            if (sessionCookie && realToken && realToken.length >= 40) {
                const now = Date.now();
                const tokenChanged = realToken !== lastVerifiedToken;
                if (tokenChanged || now - lastVerifyAt >= 15000) {
                    lastVerifiedToken = realToken;
                    lastVerifyAt = now;
                    const verify = await (0, deepseekWebClient_2.probeDeepSeekWebSession)({ userToken: realToken, cookies: Object.entries(detectedCookies).map(([k, v]) => `${k}=${v}`).join('; ') }, { timeoutMs: 15000 });
                    if (!verify.alive) {
                        await sleep(1000);
                        continue;
                    }
                }
                else {
                    await sleep(1000);
                    continue;
                }
                const cookieString = Object.entries(detectedCookies)
                    .map(([k, v]) => `${k}=${v}`)
                    .join('; ');
                return {
                    email: detectedEmail || (accountKey || '').trim() || `deepseek-web-${Date.now().toString(36)}`,
                    cookies: cookieString,
                    snlm0e: '',
                    userToken: detectedToken,
                };
            }
            await new Promise((r) => setTimeout(r, 1000));
        }
        throw new Error('Hết thời gian chờ đăng nhập DeepSeek Web. Hãy đăng nhập tại chat.deepseek.com trong cửa sổ Chrome vừa mở rồi thử lại.');
    }
    finally {
        const canCleanupProfileDir = shouldCleanupProfileDirInFinally(session.id, profileDir);
        if (activeCaptureSession && activeCaptureSession.id === session.id) {
            activeCaptureSession = null;
        }
        try {
            if (cdpClient) {
                try {
                    await Promise.race([cdpClient.send('Browser.close'), new Promise((r) => setTimeout(r, 800))]);
                }
                catch (_) { }
                cdpClient.close();
            }
        }
        catch (_) { }
        try {
            if (browserProcess && !browserProcess.killed) {
                if (process.platform === 'win32' && browserProcess.pid) {
                    try {
                        (0, child_process_1.execFileSync)('taskkill', ['/F', '/T', '/PID', String(browserProcess.pid)], {
                            windowsHide: true,
                            stdio: 'ignore',
                        });
                    }
                    catch (_) { }
                }
                else if (browserProcess.pid) {
                    try {
                        process.kill(-browserProcess.pid, 'SIGTERM');
                    }
                    catch (_) {
                        try {
                            browserProcess.kill('SIGTERM');
                        }
                        catch (_) { }
                    }
                }
            }
        }
        catch (_) { }
        if (canCleanupProfileDir) {
            cleanupOrphanAuthChrome(profileDir);
        }
    }
}
