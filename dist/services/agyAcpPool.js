"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.agyAcpPool = exports.AgyAcpPool = void 0;
exports.sanitizeAgyProfileSlug = sanitizeAgyProfileSlug;
exports.resolveIsolatedAgyProfileDirs = resolveIsolatedAgyProfileDirs;
exports.buildIsolatedAgyEnv = buildIsolatedAgyEnv;
exports.parseAgyUsageJson = parseAgyUsageJson;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const child_process_1 = require("child_process");
const agyAcpClient_1 = require("./agyAcpClient");
const agyCliProvider_1 = require("./agyCliProvider");
const quotaTracker_1 = require("./quotaTracker");
const USAGE_CACHE_TTL_MS = 60_000;
function sanitizeAgyProfileSlug(name) {
    const cleaned = String(name || 'default')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return cleaned || 'agy-profile';
}
/**
 * Tạo đường dẫn cô lập hoàn toàn cho 1 tài khoản `agy_acp` (theo kiểu T3 Code):
 * - rootDir:    ~/.switch-google/agy-profiles/<slug>
 * - geminiDir:  <rootDir>/.gemini
 * - appDataDir: <rootDir>/.gemini/antigravity-cli
 * Việc đặt appDataDir trùng vị trí mặc định dưới `HOME=<rootDir>` giúp cả `agy acp`, `agy acp --login`,
 * `agy models` và `agy usage --json` cùng dùng chung đúng 1 bộ thông tin đăng nhập cô lập.
 */
function resolveIsolatedAgyProfileDirs(baseDir, profileName) {
    const slug = sanitizeAgyProfileSlug(profileName);
    const rootDir = path_1.default.join(baseDir, 'agy-profiles', slug);
    const geminiDir = path_1.default.join(rootDir, '.gemini');
    const appDataDir = path_1.default.join(geminiDir, 'antigravity-cli');
    return { slug, rootDir, geminiDir, appDataDir };
}
/**
 * Dựng bộ biến môi trường cô lập đầy đủ cho 1 tài khoản `agy_acp` (hỗ trợ chuẩn cả macOS/Linux lẫn Windows).
 * Trên Windows phải đồng bộ đủ HOME, USERPROFILE, HOMEDRIVE, HOMEPATH, APPDATA và LOCALAPPDATA
 * để `agy.exe` (login / acp / usage) luôn đọc/ghi đúng cùng một kho credential cô lập.
 */
function buildIsolatedAgyEnv(rootDir, baseEnv = process.env, platform = process.platform) {
    const env = { ...baseEnv };
    if (!rootDir || !rootDir.trim())
        return env;
    const cleanRoot = rootDir.trim();
    env.HOME = cleanRoot;
    if (platform === 'win32') {
        env.USERPROFILE = cleanRoot;
        const driveMatch = cleanRoot.match(/^([a-zA-Z]:)(.*)$/);
        if (driveMatch) {
            env.HOMEDRIVE = driveMatch[1];
            env.HOMEPATH = driveMatch[2] || '\\';
        }
        env.APPDATA = path_1.default.win32.join(cleanRoot, 'AppData', 'Roaming');
        env.LOCALAPPDATA = path_1.default.win32.join(cleanRoot, 'AppData', 'Local');
    }
    return env;
}
/**
 * Parse đầu ra JSON của lệnh `agy usage --json`.
 */
function parseAgyUsageJson(accountKey, rawStdout) {
    const checkedAt = Date.now();
    const base = {
        accountKey,
        available: false,
        checkedAt,
        groups: [],
        gemini5hPercent: null,
        geminiWeeklyPercent: null,
        claude5hPercent: null,
        claudeWeeklyPercent: null
    };
    try {
        const jsonStart = rawStdout.indexOf('{');
        const jsonText = jsonStart >= 0 ? rawStdout.slice(jsonStart) : rawStdout;
        const parsed = JSON.parse(jsonText);
        const rawGroups = parsed?.command?.data?.groups;
        if (!Array.isArray(rawGroups)) {
            return { ...base, error: 'Đầu ra agy usage không chứa dữ liệu quota groups.' };
        }
        const groups = [];
        let gemini5h = null;
        let geminiWeekly = null;
        let claude5h = null;
        let claudeWeekly = null;
        for (const g of rawGroups) {
            if (!g || typeof g !== 'object')
                continue;
            const gName = String(g.name || '');
            const buckets = [];
            for (const b of Array.isArray(g.buckets) ? g.buckets : []) {
                if (!b || typeof b !== 'object')
                    continue;
                const frac = Math.max(0, Math.min(1, Number(b.remaining_fraction ?? 0)));
                const pct = Math.round(frac * 100);
                const bucket = {
                    id: String(b.id || ''),
                    name: String(b.name || ''),
                    window: String(b.window || ''),
                    remainingFraction: frac,
                    remainingPercent: pct,
                    resetTime: String(b.reset_time || ''),
                    description: b.description ? String(b.description) : undefined
                };
                buckets.push(bucket);
                const idLower = bucket.id.toLowerCase();
                const winLower = bucket.window.toLowerCase();
                const groupLower = gName.toLowerCase();
                if (idLower.includes('gemini') || groupLower.includes('gemini')) {
                    if (winLower === '5h' || idLower.includes('5h'))
                        gemini5h = pct;
                    if (winLower === 'weekly' || idLower.includes('weekly'))
                        geminiWeekly = pct;
                }
                else if (idLower.includes('3p') || groupLower.includes('claude') || groupLower.includes('gpt')) {
                    if (winLower === '5h' || idLower.includes('5h'))
                        claude5h = pct;
                    if (winLower === 'weekly' || idLower.includes('weekly'))
                        claudeWeekly = pct;
                }
            }
            groups.push({
                name: gName,
                description: g.description ? String(g.description) : undefined,
                buckets
            });
        }
        return {
            accountKey,
            available: true,
            checkedAt,
            groups,
            gemini5hPercent: gemini5h,
            geminiWeeklyPercent: geminiWeekly,
            claude5hPercent: claude5h,
            claudeWeeklyPercent: claudeWeekly
        };
    }
    catch (err) {
        return {
            ...base,
            error: `Không thể đọc JSON từ agy usage: ${err?.message || err}`
        };
    }
}
/**
 * Pool quản lý nhiều kết nối `agy acp --stdio` cô lập theo từng tài khoản:
 * - Xoay vòng đa tài khoản dựa trên hạn mức thực (`agy usage --json`) và trạng thái cooldown
 * - Giữ tiến trình ACP ấm cho mỗi tài khoản, tự phục hồi khi crash, tự dọn khi idle hoặc tắt server
 * - Hỗ trợ đăng nhập tương tác chính chủ `agy acp --login` cho từng thư mục tài khoản cô lập
 */
class AgyAcpPool {
    static instance;
    clients = new Map();
    cooldownUntil = new Map();
    familyCooldownUntil = new Map();
    usageCache = new Map();
    loginSessions = new Map();
    rrCursor = 0;
    currentTurnAccount = null;
    currentTurnRequests = 0;
    currentTurnTokens = 0;
    clientFactory;
    execFileFn;
    spawnFn;
    binaryPathOverride;
    constructor(deps) {
        this.clientFactory = deps?.clientFactory || ((opts) => new agyAcpClient_1.AgyAcpClient(opts));
        this.execFileFn = deps?.execFileFn || child_process_1.execFile;
        this.spawnFn = deps?.spawnFn || child_process_1.spawn;
        this.binaryPathOverride = deps?.binaryPath;
    }
    static getInstance() {
        if (!AgyAcpPool.instance) {
            AgyAcpPool.instance = new AgyAcpPool();
        }
        return AgyAcpPool.instance;
    }
    getOrCreateClient(account) {
        const existing = this.clients.get(account.key);
        if (existing) {
            return existing;
        }
        const env = account.rootDir && !account.isDefaultSystem
            ? buildIsolatedAgyEnv(account.rootDir)
            : { ...process.env };
        if (account.rootDir && !account.isDefaultSystem && process.platform === 'win32') {
            try {
                if (env.APPDATA)
                    fs_1.default.mkdirSync(env.APPDATA, { recursive: true });
                if (env.LOCALAPPDATA)
                    fs_1.default.mkdirSync(env.LOCALAPPDATA, { recursive: true });
            }
            catch (_) { }
        }
        const client = this.clientFactory({
            profileKey: account.key,
            binaryPath: this.binaryPathOverride,
            appDataDir: account.appDataDir,
            geminiDir: account.geminiDir,
            cwd: account.rootDir ? path_1.default.join(account.rootDir, 'workspace') : undefined,
            env
        });
        this.clients.set(account.key, client);
        return client;
    }
    /**
     * Đặt cooldown cho tài khoản. Nếu truyền modelId thì chỉ khóa đúng nhóm quota (Gemini hoặc Claude/GPT)
     * của tài khoản đó, nhóm còn lại vẫn dùng được.
     */
    markCooldown(accountKey, durationSeconds, modelId) {
        const seconds = Math.max(15, durationSeconds);
        const until = Date.now() + seconds * 1000;
        if (modelId) {
            this.familyCooldownUntil.set(`${accountKey}::${(0, agyAcpClient_1.getAcpModelFamily)(modelId)}`, until);
            return;
        }
        this.cooldownUntil.set(accountKey, until);
        quotaTracker_1.quotaTracker.markThrottled(accountKey, seconds);
    }
    clearCooldown(accountKey, modelId) {
        if (modelId) {
            this.familyCooldownUntil.delete(`${accountKey}::${(0, agyAcpClient_1.getAcpModelFamily)(modelId)}`);
        }
        this.cooldownUntil.delete(accountKey);
        quotaTracker_1.quotaTracker.clearThrottled(accountKey);
    }
    /**
     * Thời gian cooldown còn lại (giây). Có modelId: tính cooldown toàn tài khoản + nhóm quota của model đó.
     * Không có modelId: lấy giá trị lớn nhất trong cooldown toàn tài khoản và mọi nhóm.
     */
    getCooldownRemainingSeconds(accountKey, modelId) {
        const now = Date.now();
        const readEntry = (map, key) => {
            const until = map.get(key);
            if (!until)
                return 0;
            const rem = Math.ceil((until - now) / 1000);
            if (rem <= 0) {
                map.delete(key);
                return 0;
            }
            return rem;
        };
        let remaining = readEntry(this.cooldownUntil, accountKey);
        if (modelId) {
            remaining = Math.max(remaining, readEntry(this.familyCooldownUntil, `${accountKey}::${(0, agyAcpClient_1.getAcpModelFamily)(modelId)}`));
        }
        else {
            for (const family of ['gemini', 'claude']) {
                remaining = Math.max(remaining, readEntry(this.familyCooldownUntil, `${accountKey}::${family}`));
            }
        }
        return remaining;
    }
    /**
     * Thời gian chờ ngắn nhất để CÓ ÍT NHẤT 1 tài khoản dùng lại được nhóm quota của model này.
     * Trả 0 nếu đang có ít nhất 1 tài khoản khả dụng.
     */
    getFamilyCooldownRemaining(accounts, modelId) {
        if (!accounts || accounts.length === 0)
            return 0;
        let minRemaining = Number.POSITIVE_INFINITY;
        for (const acc of accounts) {
            const rem = this.getCooldownRemainingSeconds(acc.key, modelId);
            if (rem === 0)
                return 0;
            minRemaining = Math.min(minRemaining, rem);
        }
        return Number.isFinite(minRemaining) ? minRemaining : 0;
    }
    /**
     * Lấy hạn mức quota thực tế từ `agy usage --json` cho một tài khoản (hệ thống mặc định hoặc cô lập).
     */
    async fetchAccountUsage(account, options) {
        const cached = this.usageCache.get(account.key);
        if (!options?.forceRefresh && cached && Date.now() < cached.expiresAt) {
            return cached.value;
        }
        const bin = this.binaryPathOverride || (0, agyCliProvider_1.resolveAgyBinaryPath)();
        if (!bin) {
            return {
                accountKey: account.key,
                available: false,
                checkedAt: Date.now(),
                groups: [],
                gemini5hPercent: null,
                geminiWeeklyPercent: null,
                claude5hPercent: null,
                claudeWeeklyPercent: null,
                error: 'Chưa tìm thấy binary agy.'
            };
        }
        let env = { ...process.env };
        if (account.rootDir && !account.isDefaultSystem) {
            fs_1.default.mkdirSync(account.rootDir, { recursive: true, mode: 0o700 });
            env = buildIsolatedAgyEnv(account.rootDir);
            if (process.platform === 'win32') {
                try {
                    if (env.APPDATA)
                        fs_1.default.mkdirSync(env.APPDATA, { recursive: true });
                    if (env.LOCALAPPDATA)
                        fs_1.default.mkdirSync(env.LOCALAPPDATA, { recursive: true });
                }
                catch (_) { }
            }
        }
        const snapshot = await new Promise((resolve) => {
            this.execFileFn(bin, ['usage', '--json'], { timeout: 12_000, env, windowsHide: true }, (err, stdout, stderr) => {
                if (err && !stdout) {
                    resolve({
                        accountKey: account.key,
                        available: false,
                        checkedAt: Date.now(),
                        groups: [],
                        gemini5hPercent: null,
                        geminiWeeklyPercent: null,
                        claude5hPercent: null,
                        claudeWeeklyPercent: null,
                        error: (stderr || err?.message || 'Lỗi chạy agy usage').trim().slice(0, 240)
                    });
                    return;
                }
                resolve(parseAgyUsageJson(account.key, String(stdout || '')));
            });
        });
        if (snapshot.available) {
            // Đồng bộ mức quota thấp nhất vào QuotaTracker để UI & Rotator cùng nắm bắt
            const fractions = [
                snapshot.gemini5hPercent,
                snapshot.geminiWeeklyPercent,
                snapshot.claude5hPercent,
                snapshot.claudeWeeklyPercent
            ].filter((v) => typeof v === 'number');
            if (fractions.length > 0) {
                const minFrac = Math.min(...fractions) / 100;
                quotaTracker_1.quotaTracker.updateQuota(account.key, account.email, minFrac);
            }
        }
        this.usageCache.set(account.key, {
            value: snapshot,
            expiresAt: Date.now() + USAGE_CACHE_TTL_MS
        });
        return snapshot;
    }
    /**
     * Kiểm tra năng lực thực tế của một tài khoản ACP (authenticated, models, tier).
     */
    async probeAccount(account) {
        const client = this.getOrCreateClient(account);
        const probe = await client.probeCapabilities();
        return {
            accountKey: account.key,
            authenticated: probe.authenticated,
            availableModels: probe.availableModels,
            tier: probe.tier,
            agentVersion: probe.agentVersion,
            running: client.isRunning(),
            cooldownRemainingSeconds: this.getCooldownRemainingSeconds(account.key),
            error: probe.error
        };
    }
    /**
     * Chọn thứ tự ứng viên tối ưu theo chế độ xoay (RotationConfig):
     * 1. Loại bỏ tài khoản đang cooldown (nếu tất cả đều cooldown, vẫn thử tài khoản sắp hết hạn nhất).
     * 2. Tuân theo 4 chiến lược:
     *    - `fixed`: Luôn ưu tiên tài khoản `activeAccountKey` (hoặc tài khoản đầu tiên) cố định, các tài khoản còn lại đứng sau làm failover.
     *    - `fallback`: Giữ nguyên thứ tự ưu tiên danh sách tài khoản (chỉ chuyển sang tài khoản sau khi tài khoản chính lỗi/cooldown).
     *    - `least-traffic`: Ưu tiên tài khoản có tổng token đã dùng thấp nhất -> lâu chưa dùng nhất -> rảnh & còn nhiều quota.
     *    - `round-robin` (mặc định): Ưu tiên tài khoản rảnh + % quota 5h/weekly cao, luân phiên đều qua `rrCursor`.
     * 3. Hỗ trợ giữ nguyên tài khoản trong cùng 1 lượt (`requestsPerTurn` / `tokensPerTurn`) cho `round-robin` và `least-traffic`.
     */
    orderCandidateAccounts(accounts, modelId, rotation) {
        if (accounts.length === 0)
            return [];
        const strategy = rotation?.strategy || 'round-robin';
        // 1. Chế độ Cố Định (fixed): nếu activeAccountKey thuộc danh sách ACP này, chỉ giữ duy nhất tài khoản đó (không tự nhảy sang tài khoản khác).
        //    Ngoại lệ: fixedFallbackPolicy='resilient' -> ưu tiên tài khoản ghim nếu còn khả dụng, nếu không thì failover sang tài khoản khác.
        if (strategy === 'fixed' && rotation?.activeAccountKey) {
            const pinned = accounts.find((a) => a.key === rotation.activeAccountKey);
            if (pinned) {
                if (rotation.fixedFallbackPolicy !== 'resilient') {
                    return [pinned];
                }
                if (this.getCooldownRemainingSeconds(pinned.key, modelId) <= 0) {
                    return [pinned, ...accounts.filter((a) => a.key !== pinned.key)];
                }
                // Pinned đang cooldown -> rơi xuống logic xếp hạng bình thường (các tài khoản khác khả dụng đứng trước)
            }
        }
        if (accounts.length <= 1)
            return [...accounts];
        const isClaude = String(modelId || '').toLowerCase().includes('claude');
        const available = [];
        const cooling = [];
        for (const acc of accounts) {
            if (this.getCooldownRemainingSeconds(acc.key, modelId) > 0) {
                cooling.push(acc);
            }
            else {
                available.push(acc);
            }
        }
        cooling.sort((a, b) => this.getCooldownRemainingSeconds(a.key, modelId) - this.getCooldownRemainingSeconds(b.key, modelId));
        if (available.length === 0) {
            return cooling;
        }
        const scoreAccount = (acc) => {
            let score = 100;
            const client = this.clients.get(acc.key);
            if (client?.isBusy())
                score -= 25;
            const cachedUsage = this.usageCache.get(acc.key)?.value;
            if (cachedUsage?.available) {
                const fiveH = isClaude ? cachedUsage.claude5hPercent : cachedUsage.gemini5hPercent;
                const weekly = isClaude ? cachedUsage.claudeWeeklyPercent : cachedUsage.geminiWeeklyPercent;
                if (typeof fiveH === 'number')
                    score += fiveH * 0.6;
                if (typeof weekly === 'number')
                    score += weekly * 0.4;
                if (fiveH === 0 || weekly === 0)
                    score -= 120;
            }
            return score;
        };
        // 2. Chế độ Dự phòng (fallback): Ưu tiên tài khoản mặc định (nếu có trong pool) ở vị trí #1, còn lại giữ nguyên thứ tự
        if (strategy === 'fallback') {
            if (rotation?.activeAccountKey) {
                const idx = available.findIndex((a) => a.key === rotation.activeAccountKey);
                if (idx > 0) {
                    return [available[idx], ...available.slice(0, idx), ...available.slice(idx + 1)];
                }
            }
            return [...available];
        }
        // Lưu phiên hội thoại (Sticky Session): ưu tiên giữ đúng tài khoản đang phục vụ phiên trước
        if (rotation?.preferredAccountKey) {
            const prefIdx = available.findIndex((a) => a.key === rotation.preferredAccountKey);
            if (prefIdx >= 0) {
                const prefAcc = available[prefIdx];
                return [prefAcc, ...available.slice(0, prefIdx), ...available.slice(prefIdx + 1)];
            }
        }
        // Kiểm tra Multi-turn (`requestsPerTurn > 1`): giữ nguyên tài khoản đang phục vụ trong lượt nếu chưa chạm ngưỡng
        const requestsPerTurn = Math.max(1, rotation?.requestsPerTurn || 1);
        const tokensPerTurn = Math.max(1, rotation?.tokensPerTurn || 50000);
        const canContinueCurrentTurn = requestsPerTurn > 1 &&
            this.currentTurnAccount !== null &&
            this.currentTurnRequests < requestsPerTurn &&
            this.currentTurnTokens < tokensPerTurn;
        if (canContinueCurrentTurn) {
            const turnIdx = available.findIndex((a) => a.key === this.currentTurnAccount);
            if (turnIdx >= 0) {
                const currentAcc = available[turnIdx];
                const rest = [...available.slice(0, turnIdx), ...available.slice(turnIdx + 1)];
                return [currentAcc, ...rest];
            }
        }
        // 3. Chế độ Ít lưu lượng nhất (least-traffic): Chọn tài khoản tiêu thụ ít token nhất
        if (strategy === 'least-traffic') {
            const tokensMap = rotation?.tokensByAccount || {};
            const lastUsedMap = rotation?.lastUsedByAccount || {};
            return [...available].sort((a, b) => {
                const tokA = tokensMap[a.key] || 0;
                const tokB = tokensMap[b.key] || 0;
                if (tokA !== tokB)
                    return tokA - tokB;
                const lastA = lastUsedMap[a.key] || 0;
                const lastB = lastUsedMap[b.key] || 0;
                if (lastA !== lastB)
                    return lastA - lastB;
                return scoreAccount(b) - scoreAccount(a);
            });
        }
        // 4. Chế độ Xoay vòng (round-robin): Xoay vòng mảng gốc trước khi sort ổn định theo điểm quota/trạng thái
        const offset = this.rrCursor % Math.max(1, available.length);
        this.rrCursor = (this.rrCursor + 1) % 100000;
        const rotated = [...available.slice(offset), ...available.slice(0, offset)];
        rotated.sort((a, b) => scoreAccount(b) - scoreAccount(a));
        return rotated;
    }
    /**
     * Thực thi completion qua ACP Pool với tự động xoay vòng & failover đa tài khoản.
     */
    async executeCompletionWithFailover(options) {
        if (!options.accounts || options.accounts.length === 0) {
            const err = new Error('Không có tài khoản Antigravity ACP nào khả dụng.');
            err.status = 503;
            throw err;
        }
        const ordered = this.orderCandidateAccounts(options.accounts, options.modelId, options.rotation);
        if (options.rotation?.strategy === 'fixed' &&
            options.rotation?.fixedFallbackPolicy !== 'resilient' &&
            options.rotation?.activeAccountKey &&
            ordered.length === 1 &&
            ordered[0].key === options.rotation.activeAccountKey) {
            const cdSec = this.getCooldownRemainingSeconds(ordered[0].key, options.modelId);
            if (cdSec > 0) {
                const err = new Error(`Chế độ Cố Định: Cổng Antigravity ACP [${ordered[0].key}] đang cooldown (${cdSec}s, không tự chuyển sang tài khoản khác).`);
                err.status = 429;
                err.retryAfterSeconds = cdSec;
                throw err;
            }
        }
        let lastError = null;
        for (const acc of ordered) {
            let hasStreamed = false;
            const client = this.getOrCreateClient(acc);
            try {
                const result = await client.runPrompt({
                    promptBlocks: options.promptBlocks,
                    modelId: options.modelId,
                    effort: options.effort,
                    timeoutMs: options.timeoutMs,
                    signal: options.signal,
                    onTextDelta: (delta) => {
                        hasStreamed = true;
                        options.onTextDelta?.(delta);
                    },
                    onReasoningDelta: (delta) => {
                        hasStreamed = true;
                        options.onReasoningDelta?.(delta);
                    }
                });
                this.clearCooldown(acc.key, options.modelId);
                // Cập nhật trạng thái lượt (turn) để hỗ trợ `requestsPerTurn` / `tokensPerTurn`
                const usedTokens = result.usage?.totalTokens || 0;
                if (this.currentTurnAccount === acc.key) {
                    this.currentTurnRequests += 1;
                    this.currentTurnTokens += usedTokens;
                }
                else {
                    this.currentTurnAccount = acc.key;
                    this.currentTurnRequests = 1;
                    this.currentTurnTokens = usedTokens;
                }
                return {
                    ...result,
                    accountKey: acc.key,
                    accountEmail: acc.email,
                    transport: 'acp'
                };
            }
            catch (err) {
                lastError = err;
                if (this.currentTurnAccount === acc.key) {
                    this.currentTurnAccount = null;
                    this.currentTurnRequests = 0;
                    this.currentTurnTokens = 0;
                }
                // Nếu client đã ngắt kết nối (499) hoặc đã gửi dữ liệu stream về client -> không failover nữa
                if (err?.status === 499 || options.signal?.aborted || hasStreamed) {
                    throw err;
                }
                if (err?.status === 429) {
                    // Cạn quota: khóa đúng nhóm quota (Gemini / Claude) theo thời gian reset thật nếu có trong thông báo
                    const retrySec = typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
                        ? Math.min(err.retryAfterSeconds, 6 * 3600)
                        : 300;
                    this.markCooldown(acc.key, retrySec, options.modelId || 'gemini');
                }
                else if (err?.status === 401 || err?.status === 403) {
                    this.markCooldown(acc.key, 1800);
                }
                else {
                    // Lỗi tạm thời/crash -> đóng client để lần sau respawn sạch
                    client.shutdown();
                    this.clients.delete(acc.key);
                    this.markCooldown(acc.key, 30);
                }
                options.onAccountFailover?.(acc, err);
            }
        }
        throw lastError || Object.assign(new Error('Tất cả tài khoản Antigravity ACP đều thất bại.'), { status: 503 });
    }
    /**
     * Kích hoạt phiên đăng nhập chính chủ `agy acp --login` cho 1 thư mục tài khoản cô lập.
     */
    startInteractiveLogin(account) {
        const bin = this.binaryPathOverride || (0, agyCliProvider_1.resolveAgyBinaryPath)();
        if (!bin) {
            return {
                accountKey: account.key,
                status: 'error',
                message: 'Chưa cài đặt binary `agy` CLI trên máy.',
                startedAt: Date.now(),
                finishedAt: Date.now()
            };
        }
        // Dừng phiên login cũ nếu đang chạy trùng accountKey
        const prev = this.loginSessions.get(account.key);
        if (prev?.child && !prev.child.killed) {
            try {
                prev.child.kill('SIGTERM');
            }
            catch (_) { }
        }
        // Đảm bảo tắt ACP client cũ nếu tồn tại để phiên login ghi thông tin xác thực sạch
        this.shutdownAccount(account.key);
        if (account.rootDir)
            fs_1.default.mkdirSync(account.rootDir, { recursive: true, mode: 0o700 });
        if (account.geminiDir)
            fs_1.default.mkdirSync(account.geminiDir, { recursive: true, mode: 0o700 });
        if (account.appDataDir)
            fs_1.default.mkdirSync(account.appDataDir, { recursive: true, mode: 0o700 });
        const args = ['acp', '--login', '--app-data-dir', 'antigravity-cli', '--gemini-dir', '.gemini'];
        const env = account.rootDir && !account.isDefaultSystem
            ? buildIsolatedAgyEnv(account.rootDir)
            : { ...process.env };
        if (account.rootDir && !account.isDefaultSystem && process.platform === 'win32') {
            try {
                if (env.APPDATA)
                    fs_1.default.mkdirSync(env.APPDATA, { recursive: true });
                if (env.LOCALAPPDATA)
                    fs_1.default.mkdirSync(env.LOCALAPPDATA, { recursive: true });
            }
            catch (_) { }
        }
        const sessionState = {
            accountKey: account.key,
            status: 'running',
            message: 'Đang mở luồng đăng nhập Google chính chủ qua `agy acp --login`... Hãy hoàn tất xác thực trên trình duyệt.',
            startedAt: Date.now()
        };
        const child = this.spawnFn(bin, args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            shell: false,
            windowsHide: true,
            env
        });
        const inspectChunk = (chunk) => {
            const text = chunk.toString();
            const urlMatch = text.match(/https:\/\/[^\s"'<>]+/i);
            if (urlMatch && !sessionState.authUrl) {
                sessionState.authUrl = urlMatch[0];
            }
        };
        let errBuf = '';
        child.stdout?.on('data', inspectChunk);
        child.stderr?.on('data', (chunk) => {
            inspectChunk(chunk);
            errBuf = (errBuf + chunk.toString()).slice(-1000);
        });
        const timeout = setTimeout(() => {
            if (sessionState.status === 'running') {
                sessionState.status = 'error';
                sessionState.finishedAt = Date.now();
                sessionState.message = 'Hết thời gian chờ đăng nhập (5 phút). Vui lòng thử lại.';
                try {
                    if (!child.killed)
                        child.kill('SIGTERM');
                }
                catch (_) { }
            }
        }, 5 * 60 * 1000);
        if (typeof timeout.unref === 'function')
            timeout.unref();
        child.on('error', (err) => {
            clearTimeout(timeout);
            sessionState.status = 'error';
            sessionState.finishedAt = Date.now();
            sessionState.message = `Không thể chạy agy acp --login: ${err?.message || err}`;
        });
        child.on('close', (code) => {
            clearTimeout(timeout);
            if (sessionState.status !== 'running')
                return;
            sessionState.finishedAt = Date.now();
            if (code === 0) {
                sessionState.status = 'success';
                sessionState.message = 'Đăng nhập tài khoản Google Antigravity ACP thành công!';
                this.usageCache.delete(account.key);
                this.clearCooldown(account.key);
            }
            else {
                sessionState.status = 'error';
                sessionState.message = `Đăng nhập thất bại (code=${code}): ${errBuf.trim().slice(0, 200) || 'Người dùng hủy hoặc lỗi kết nối'}`;
            }
        });
        this.loginSessions.set(account.key, { status: sessionState, child });
        return { ...sessionState };
    }
    getLoginSessionStatus(accountKey) {
        const entry = this.loginSessions.get(accountKey);
        return entry ? { ...entry.status } : null;
    }
    getRuntimeSummary() {
        const keys = new Set([...this.clients.keys(), ...this.cooldownUntil.keys()]);
        const list = [];
        for (const key of keys) {
            const client = this.clients.get(key);
            list.push({
                accountKey: key,
                running: client?.isRunning() || false,
                busy: client?.isBusy() || false,
                lastActivityAt: client?.getLastActivityAt() || 0,
                cooldownRemainingSeconds: this.getCooldownRemainingSeconds(key),
                tier: client?.getCachedTier(),
                modelCount: client?.getCachedModels().length || 0
            });
        }
        return list;
    }
    shutdownAccount(accountKey) {
        const client = this.clients.get(accountKey);
        if (client) {
            client.shutdown();
            this.clients.delete(accountKey);
        }
        this.usageCache.delete(accountKey);
    }
    shutdownAll() {
        for (const client of this.clients.values()) {
            client.shutdown();
        }
        this.clients.clear();
        for (const entry of this.loginSessions.values()) {
            if (entry.child && !entry.child.killed) {
                try {
                    entry.child.kill('SIGTERM');
                }
                catch (_) { }
            }
        }
        this.loginSessions.clear();
    }
}
exports.AgyAcpPool = AgyAcpPool;
exports.agyAcpPool = AgyAcpPool.getInstance();
