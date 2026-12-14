"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.AccountRotator = void 0;
const tracker_1 = require("../usage/tracker");
const quotaTracker_1 = require("../services/quotaTracker");
const externalProviders_1 = require("../services/externalProviders");
const agyAcpPool_1 = require("../services/agyAcpPool");
const antigravityErrorClassifier_1 = require("../services/antigravityErrorClassifier");
const portHealth_1 = require("../services/portHealth");
/** Các loại profile Google có thể bị Antigravity policy block và có thể chuyển sang Web Mode để cứu. */
const WEB_UPGRADABLE_TYPES = ['oauth', 'token'];
/** Các loại profile Google chịu tác động của cờ isBlockedAntigravity. */
const BLOCKABLE_GOOGLE_TYPES = ['oauth', 'token', 'agy_acp'];
class AccountRotator {
    static SETTING_DISABLED_PROFILES = 'disabled_profiles';
    manager;
    sqlite;
    currentIndex = 0;
    stats = new Map();
    disabledProfiles = new Set();
    upgradingProfiles = new Set();
    probingProfiles = new Set();
    lastFallbackLogAt = new Map();
    currentlyServingAccount = null;
    lastServedAt = 0;
    // Turn management (Số lượt gọi và token cho mỗi vòng)
    currentTurnAccount = null;
    currentTurnRequests = 0;
    currentTurnTokens = 0;
    poolCursors = new Map();
    poolTurns = new Map();
    // Rate-Limit Guard: Chống gọi song song, giới hạn RPM mềm, giãn cách lượt gọi & circuit breaker
    inFlightCounts = new Map();
    recentRequestTimestamps = new Map();
    consecutive429s = new Map();
    constructor(manager) {
        this.manager = manager;
        this.sqlite = manager.getStorage().getSqlite();
        this.loadDisabledProfiles();
        this.startBackgroundTokenPrewarmer();
        this.startBackgroundPolicyProber();
    }
    loadDisabledProfiles() {
        try {
            const raw = this.sqlite.getSetting(AccountRotator.SETTING_DISABLED_PROFILES, '[]');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                for (const name of parsed) {
                    if (typeof name === 'string' && name.trim()) {
                        this.disabledProfiles.add(name);
                    }
                }
            }
        }
        catch {
            // ignore malformed setting
        }
    }
    saveDisabledProfiles() {
        try {
            this.sqlite.setSetting(AccountRotator.SETTING_DISABLED_PROFILES, JSON.stringify([...this.disabledProfiles]));
        }
        catch {
            // ignore sqlite write issues
        }
    }
    /**
     * Background Token Pre-Warmer: Tự động làm mới OAuth access_token trước khi hết hạn 5 phút
     * Giúp request thực tế luôn có sẵn token nóng trong RAM (0ms OAuth handshake wait)
     */
    startBackgroundTokenPrewarmer() {
        setInterval(async () => {
            try {
                const profiles = this.manager.listProfiles();
                const now = Date.now();
                for (const p of profiles) {
                    // Bỏ qua tài khoản đã bị tắt hoặc bị ban/chặn để không gửi refresh token đồng loạt lên Google
                    if (this.disabledProfiles.has(p.name) || p.isBlockedAntigravity || this.isAccountBanned(p, now)) {
                        continue;
                    }
                    if (p.type === 'oauth' || p.type === 'token') {
                        const exp = p.tokens?.expiry_date;
                        // Nếu sắp hết hạn trong vòng 5 phút tới và có refresh_token
                        if (exp && exp - now < 5 * 60 * 1000 && p.tokens?.refresh_token) {
                            await this.manager.getTokenForProfile(p.name, true).catch(() => { });
                        }
                    }
                }
            }
            catch (_) { }
        }, 60 * 1000).unref();
    }
    /**
     * Background Policy Prober: quét định kỳ các tài khoản đang policy block có nextProbeAt đã đến hạn
     * (backoff 6h → 24h → 72h → 7d). Nếu health check nhẹ trả về OK -> tự động mở khóa.
     */
    startBackgroundPolicyProber() {
        setInterval(() => {
            this.probeBlockedAccounts().catch(() => { });
        }, 5 * 60 * 1000).unref();
    }
    async probeBlockedAccounts(now = Date.now()) {
        const profiles = this.manager.listProfiles();
        const probed = [];
        const recovered = [];
        for (const p of profiles) {
            if (!p.isBlockedAntigravity || p.blockType !== 'policy')
                continue;
            if (p.type !== 'oauth' && p.type !== 'token')
                continue;
            if (this.disabledProfiles.has(p.name) || this.probingProfiles.has(p.name))
                continue;
            if (!p.nextProbeAt || p.nextProbeAt > now)
                continue;
            this.probingProfiles.add(p.name);
            probed.push(p.name);
            try {
                const tokenData = await this.manager.getTokenForProfile(p.name);
                const health = await this.manager.checkAntigravityHealth(tokenData.access_token);
                if (health.ok) {
                    this.unbanAccount(p.name);
                    recovered.push(p.name);
                    console.log(`[PortHealth] ✓ Probe OK: tài khoản [${p.name}] đã được Google mở khóa, tự động đưa trở lại vòng xoay.`);
                }
                else {
                    const cls = (0, antigravityErrorClassifier_1.classifyAntigravityError)(health.status, health.message);
                    if (cls.isPolicyBlock) {
                        this.manager.recordPolicyProbeFailure(p.name, cls.reason);
                        console.log(`[PortHealth] Probe vẫn bị policy block cho [${p.name}] — đã tăng backoff kiểm tra lại.`);
                    }
                }
            }
            catch (err) {
                console.warn(`[PortHealth] Probe lỗi cho [${p.name}]: ${err.message}`);
            }
            finally {
                this.probingProfiles.delete(p.name);
            }
        }
        return { probed, recovered };
    }
    /**
     * Chọn transport thực tế cho một port logic: port chính nếu khỏe, hoặc fallbackProfile nếu port chính bị khóa/ban.
     */
    resolvePortTransport(profileName, now = Date.now()) {
        let allProfiles = {};
        try {
            const storage = this.manager.getStorage();
            if (storage && typeof storage.load === 'function') {
                allProfiles = storage.load().profiles || {};
            }
        }
        catch (_) { }
        const rawPrimary = this.manager.getRawProfile(profileName);
        if (rawPrimary && !allProfiles[profileName]) {
            allProfiles[profileName] = rawPrimary;
        }
        const primary = allProfiles[profileName] || rawPrimary;
        if (!primary) {
            return {
                logicalProfile: profileName,
                effectiveProfile: profileName,
                transport: 'other',
                viaFallback: false,
                fallbackReason: 'Không tìm thấy profile'
            };
        }
        const toSummary = (p) => ({
            name: p.name,
            type: p.type || 'oauth',
            isBlockedAntigravity: p.isBlockedAntigravity,
            bannedUntil: p.bannedUntil,
            blockType: p.blockType
        });
        return (0, portHealth_1.resolvePortTransport)(primary, allProfiles, {
            now,
            isPrimaryBlocked: (p) => this.isAccountBanned(toSummary(p), now),
            isFallbackBlocked: (p) => (0, portHealth_1.isProfileBlockedPersisted)(p, now) || this.isAccountBanned(toSummary(p), now),
            isDisabled: (name) => this.disabledProfiles.has(name)
        });
    }
    /** Trạng thái sức khỏe đầy đủ của một port cho API/UI. */
    getPortHealth(profileName) {
        const raw = this.manager.getRawProfile(profileName);
        if (!raw)
            return null;
        const now = Date.now();
        const summary = this.manager.listProfiles().find((p) => p.name === profileName);
        const blocked = summary
            ? this.isAccountBanned(summary, now)
            : (0, portHealth_1.isProfileBlockedPersisted)(raw, now);
        const resolved = this.resolvePortTransport(profileName, now);
        return {
            profile: profileName,
            email: raw.email,
            type: raw.type || 'oauth',
            blocked,
            blockType: raw.blockType,
            blockReason: raw.blockReason,
            blockedAt: raw.blockedAt,
            appealSubmittedAt: raw.appealSubmittedAt,
            nextProbeAt: raw.nextProbeAt,
            probeCount: raw.probeCount,
            fallbackProfile: raw.fallbackProfile,
            isUpgradingWeb: this.upgradingProfiles.has(profileName),
            isProbing: this.probingProfiles.has(profileName),
            transport: resolved.transport,
            effectiveProfile: resolved.effectiveProfile,
            viaFallback: resolved.viaFallback,
            fallbackReason: resolved.fallbackReason
        };
    }
    /** Kích hoạt phục hồi nền (single-flight) cho một port cụ thể; trả về trạng thái hiện tại. */
    async recoverProfile(profileName) {
        const raw = this.manager.getRawProfile(profileName);
        if (!raw) {
            return { started: false, state: 'not_found', message: `Profile '${profileName}' không tồn tại.` };
        }
        if (raw.type === 'web_session') {
            return { started: false, state: 'already_web', message: 'Cổng đã ở Web Mode, không cần phục hồi.' };
        }
        if (raw.type !== 'oauth' && raw.type !== 'token') {
            return { started: false, state: 'not_supported', message: 'Chỉ hỗ trợ phục hồi Web Mode cho tài khoản OAuth/Token.' };
        }
        if (this.upgradingProfiles.has(profileName)) {
            return { started: false, state: 'upgrading', message: 'Đang có tiến trình phục hồi Web Mode cho cổng này.' };
        }
        if (!raw.isBlockedAntigravity) {
            return { started: false, state: 'healthy', message: 'Cổng đang khỏe mạnh, không cần phục hồi.' };
        }
        void this.triggerAutoUpgradeToWeb(profileName);
        return {
            started: true,
            state: 'upgrading',
            message: `Đã bắt đầu phục hồi [${profileName}] sang Web Mode (chạy nền, không chặn request).`
        };
    }
    async triggerAutoUpgradeToWeb(profileName) {
        if (this.upgradingProfiles.has(profileName)) {
            return;
        }
        const raw = this.manager.getRawProfile(profileName);
        if (!raw || raw.type === 'web_session') {
            return;
        }
        this.upgradingProfiles.add(profileName);
        console.log(`[Auto-Recovery] 🚀 Phát hiện tài khoản [${profileName}] bị chặn Antigravity. Đang tự động kích hoạt chuyển sang Gemini Web Mode...`);
        // Chạy ngầm không chặn luồng chính
        (async () => {
            try {
                const { autoCaptureGeminiWebSession } = await Promise.resolve().then(() => __importStar(require('../services/webAuthAutomator')));
                const captured = await autoCaptureGeminiWebSession(180000, raw.email);
                this.manager.upgradeOauthToWebSession(profileName, captured.cookies, captured.email);
                this.unbanAccount(profileName);
                console.log(`[Auto-Recovery] ✓ Đã tự động phục hồi và chuyển [${profileName}] sang Web Mode thành công!`);
            }
            catch (err) {
                console.warn(`[Auto-Recovery] ✗ Tự động chuyển Web Mode cho [${profileName}] chưa hoàn tất: ${err.message}`);
            }
            finally {
                this.upgradingProfiles.delete(profileName);
            }
        })();
    }
    async autoRecoverBlockedAccounts() {
        const profiles = this.manager.listProfiles();
        const triggered = [];
        for (const p of profiles) {
            if (p.isBlockedAntigravity &&
                WEB_UPGRADABLE_TYPES.includes(p.type) &&
                !this.upgradingProfiles.has(p.name)) {
                triggered.push(p.name);
                this.triggerAutoUpgradeToWeb(p.name);
                break; // Tự động phục hồi từng tài khoản một để không mở nhiều trình duyệt cùng lúc
            }
        }
        return { triggered };
    }
    getRotationConfig() {
        return this.sqlite.getRotationConfig();
    }
    setRotationConfig(config) {
        this.sqlite.setRotationConfig(config);
    }
    getCurrentlyServing() {
        return {
            account: this.currentlyServingAccount,
            lastServedAt: this.lastServedAt
        };
    }
    setCurrentlyServing(profileName) {
        this.currentlyServingAccount = profileName;
        this.lastServedAt = Date.now();
    }
    isProfileDisabled(profileName) {
        return this.disabledProfiles.has(profileName);
    }
    resetTurnState() {
        this.currentTurnAccount = null;
        this.currentTurnRequests = 0;
        this.currentTurnTokens = 0;
        this.poolTurns.clear();
    }
    toggleProfileDisabled(profileName, state) {
        const isCurrentlyDisabled = this.disabledProfiles.has(profileName);
        const shouldDisable = state !== undefined ? state : !isCurrentlyDisabled;
        if (shouldDisable) {
            this.disabledProfiles.add(profileName);
            if (this.currentTurnAccount === profileName) {
                this.resetTurnState();
            }
            for (const [scope, t] of this.poolTurns.entries()) {
                if (t.account === profileName)
                    this.poolTurns.delete(scope);
            }
        }
        else {
            this.disabledProfiles.delete(profileName);
        }
        this.saveDisabledProfiles();
        return shouldDisable;
    }
    removeAccount(profileName) {
        this.stats.delete(profileName);
        if (this.disabledProfiles.delete(profileName)) {
            this.saveDisabledProfiles();
        }
        for (const [scope, t] of this.poolTurns.entries()) {
            if (t.account === profileName)
                this.poolTurns.delete(scope);
        }
        this.inFlightCounts.delete(profileName);
        this.recentRequestTimestamps.delete(profileName);
        this.consecutive429s.delete(profileName);
        quotaTracker_1.quotaTracker.clearThrottled(profileName);
        try {
            agyAcpPool_1.agyAcpPool.shutdownAccount(profileName);
            agyAcpPool_1.agyAcpPool.clearCooldown(profileName);
        }
        catch (_) { }
        if (this.currentlyServingAccount === profileName) {
            this.currentlyServingAccount = null;
        }
        if (this.currentTurnAccount === profileName) {
            this.currentTurnAccount = null;
            this.currentTurnRequests = 0;
            this.currentTurnTokens = 0;
        }
    }
    getPortStatuses() {
        const profiles = this.manager.listProfiles();
        const activeName = typeof this.manager.getActiveProfileName === 'function' ? this.manager.getActiveProfileName() : null;
        const now = Date.now();
        const usage = tracker_1.usageTracker.getStats();
        const googlePorts = profiles.map((p, idx) => {
            const s = this.stats.get(p.name);
            const isBanned = this.isAccountBanned(p, now);
            const isDisabled = this.disabledProfiles.has(p.name);
            const resolvedTransport = this.resolvePortTransport(p.name, now);
            const isUsingFallback = !isDisabled && resolvedTransport.viaFallback;
            const effectiveBanUntil = Math.max(s?.cooldownUntil || 0, p.bannedUntil || 0);
            const acpCooldownSec = p.type === 'agy_acp' ? agyAcpPool_1.agyAcpPool.getCooldownRemainingSeconds(p.name) : 0;
            const isCooldown = (!isBanned && ((s?.cooldownUntil && s.cooldownUntil > now) || acpCooldownSec > 0)) || false;
            const cooldownRemainingSeconds = isBanned && effectiveBanUntil > now
                ? Math.ceil((effectiveBanUntil - now) / 1000)
                : isCooldown
                    ? Math.max(s?.cooldownUntil ? Math.ceil((s.cooldownUntil - now) / 1000) : 0, acpCooldownSec)
                    : 0;
            let linkStatus = 'up';
            if (isDisabled)
                linkStatus = 'down';
            else if (isBanned && !isUsingFallback)
                linkStatus = 'banned';
            else if (isCooldown)
                linkStatus = 'cooldown';
            const accountTokens = usage.tokensByAccount[p.name] || (p.email ? usage.tokensByAccount[p.email] : 0) || 0;
            // Quy đổi chi phí ước tính theo VNĐ (Trung bình ~ 9.000 VNĐ / 1M token đối với Gemini Flash / Pro)
            const costVnd = Math.round((accountTokens / 1_000_000) * 9000);
            const isUpgradingWeb = this.upgradingProfiles.has(p.name);
            return {
                portNumber: idx + 1,
                profile: p.name,
                email: p.email,
                type: p.type,
                planTier: p.planTier || 'Chưa xác định',
                planExpiresAt: p.planExpiresAt || undefined,
                deviceProfile: p.deviceProfile || undefined,
                costVnd,
                isActiveDefault: p.name === activeName,
                isServingNow: p.name === this.currentlyServingAccount || (now - this.lastServedAt < 3500 && p.name === this.currentlyServingAccount),
                isDisabled,
                isBlockedAntigravity: p.isBlockedAntigravity || false,
                blockType: p.blockType,
                blockReason: p.blockReason,
                blockedAt: p.blockedAt,
                appealSubmittedAt: p.appealSubmittedAt,
                nextProbeAt: p.nextProbeAt,
                probeCount: p.probeCount,
                fallbackProfile: p.fallbackProfile,
                isUsingFallback,
                effectiveProfile: resolvedTransport.viaFallback ? resolvedTransport.effectiveProfile : undefined,
                fallbackReason: resolvedTransport.fallbackReason,
                originalType: p.originalType,
                isUpgradingWeb,
                linkStatus,
                cooldownRemainingSeconds,
                totalRequests: s?.totalRequests || 0,
                failedRequests: s?.failedRequests || 0,
                lastUsedAt: s?.lastUsedAt ? new Date(s.lastUsedAt).toLocaleTimeString() : undefined,
                totalTokens: accountTokens,
                healthScore: quotaTracker_1.quotaTracker.getHealthScore(p.name)
            };
        });
        // Tích hợp các Dịch Vụ AI Mở Rộng & Dự Phòng Tự Động đã cấu hình lên các Port tiếp theo của USW-AI-PRO
        const extProviders = externalProviders_1.ExternalProviderManager.getActiveFallbackProviders(this.sqlite);
        const extPorts = extProviders.map((ep, idx) => {
            const profileKey = `ext:${ep.id}`;
            const s = this.stats.get(profileKey);
            const isBanned = s?.isBanned || false;
            const isDisabled = this.disabledProfiles.has(profileKey);
            const isCooldown = (s?.cooldownUntil && s.cooldownUntil > now) || false;
            const cooldownRemainingSeconds = isCooldown ? Math.ceil((s.cooldownUntil - now) / 1000) : 0;
            let linkStatus = 'up';
            if (isDisabled)
                linkStatus = 'down';
            else if (isBanned)
                linkStatus = 'banned';
            else if (isCooldown)
                linkStatus = 'cooldown';
            const accountTokens = usage.tokensByAccount[profileKey] || usage.tokensByAccount[ep.name] || 0;
            const costVnd = ep.isFree ? 0 : Math.round((accountTokens / 1_000_000) * 9000);
            return {
                portNumber: googlePorts.length + idx + 1,
                profile: profileKey,
                email: ep.name,
                type: 'ext_provider',
                providerId: ep.id,
                baseUrl: ep.baseUrl,
                models: ep.models,
                planTier: `AI Mở Rộng (${ep.models?.[0] || 'Auto'})`,
                planExpiresAt: ep.isFree ? 'Miễn phí' : 'API Key',
                costVnd,
                isActiveDefault: activeName === profileKey,
                isServingNow: this.currentlyServingAccount === profileKey ||
                    this.currentlyServingAccount === ep.name ||
                    (now - this.lastServedAt < 3500 && (this.currentlyServingAccount === profileKey || this.currentlyServingAccount === ep.name)),
                isDisabled,
                isBlockedAntigravity: false,
                isUpgradingWeb: false,
                linkStatus,
                cooldownRemainingSeconds,
                totalRequests: s?.totalRequests || 0,
                failedRequests: s?.failedRequests || 0,
                lastUsedAt: s?.lastUsedAt ? new Date(s.lastUsedAt).toLocaleTimeString() : undefined,
                totalTokens: accountTokens,
                healthScore: quotaTracker_1.quotaTracker.getHealthScore(profileKey)
            };
        });
        return [...googlePorts, ...extPorts];
    }
    getStrategy() {
        return this.getRotationConfig().strategy;
    }
    setStrategy(strategy) {
        this.setRotationConfig({ strategy });
    }
    getStats() {
        const now = Date.now();
        const result = {};
        for (const [name, s] of this.stats.entries()) {
            const isCooldown = (s.cooldownUntil && s.cooldownUntil > now) || false;
            const cooldownRemainingSeconds = isCooldown ? Math.ceil((s.cooldownUntil - now) / 1000) : 0;
            result[name] = {
                totalRequests: s.totalRequests,
                failedRequests: s.failedRequests,
                isCooldown,
                cooldownRemainingSeconds,
                lastUsedAt: s.lastUsedAt ? new Date(s.lastUsedAt).toLocaleTimeString() : undefined
            };
        }
        return result;
    }
    getOrCreateStats(profileName) {
        let s = this.stats.get(profileName);
        if (!s) {
            s = { totalRequests: 0, failedRequests: 0 };
            this.stats.set(profileName, s);
        }
        return s;
    }
    markCooldown(profileName, durationSeconds) {
        const s = this.getOrCreateStats(profileName);
        s.failedRequests += 1;
        // Exponential Backoff with Full Jitter để triệt tiêu hiện tượng Thundering Herd
        // Base: 20s, nhân đôi theo số lần fail liên tiếp (tối đa 300s), cộng thêm jitter ngẫu nhiên 5-15s
        let actualDuration = durationSeconds;
        if (!actualDuration) {
            const baseDelay = 20;
            const failCount = Math.min(s.failedRequests, 4);
            const backoff = baseDelay * Math.pow(1.5, failCount);
            const jitter = Math.floor(Math.random() * 10) + 5;
            actualDuration = Math.min(300, Math.round(backoff + jitter));
        }
        s.cooldownUntil = Date.now() + actualDuration * 1000;
        quotaTracker_1.quotaTracker.markThrottled(profileName, actualDuration);
        console.warn(`[Rotator] Tài khoản [${profileName}] cooldown (Jitter Backoff) trong ${actualDuration}s.`);
        // Reset turn nếu tài khoản bị cooldown
        if (this.currentTurnAccount === profileName) {
            this.currentTurnAccount = null;
            this.currentTurnRequests = 0;
            this.currentTurnTokens = 0;
        }
    }
    recordSuccess(profileName, tokensUsed = 0) {
        const s = this.getOrCreateStats(profileName);
        s.totalRequests += 1;
        s.lastUsedAt = Date.now();
        if (this.currentTurnAccount === profileName) {
            this.currentTurnRequests += 1;
            this.currentTurnTokens += tokensUsed;
        }
    }
    clearCooldowns() {
        for (const [name, s] of this.stats) {
            // Tuyệt đối không xóa cooldown của các tài khoản đang bị ban
            if (s.isBanned)
                continue;
            s.cooldownUntil = undefined;
            quotaTracker_1.quotaTracker.clearThrottled(name);
        }
    }
    /**
     * Khóa tài khoản có thời hạn (mặc định 24h). Hết thời hạn sẽ tự mở lại.
     * Với policy block (vi phạm ToS/Google khóa dịch vụ) hãy dùng `markPolicyBlocked` —
     * khóa này KHÔNG tự hết hạn theo thời gian.
     */
    markBanned(profileName, durationMs = 86400 * 1000, blockType = 'time') {
        if (blockType === 'policy') {
            this.markPolicyBlocked(profileName);
            return;
        }
        const s = this.getOrCreateStats(profileName);
        const bannedUntil = Date.now() + durationMs;
        s.failedRequests += 1;
        s.isBanned = true;
        s.blockType = 'time';
        s.cooldownUntil = bannedUntil;
        // Lưu bền vững vào SQLite để không gọi lại kể cả sau khi daemon restart
        this.manager.setBlockedAntigravity(profileName, true, bannedUntil, 'time');
        const hours = Math.round((durationMs / 3600_000) * 10) / 10;
        console.warn(`[Rotator] Tài khoản [${profileName}] bị hạn chế/ban — đã khóa khỏi vòng xoay trong ${hours}h (không gọi lại cho đến khi hết hạn hoặc khôi phục).`);
        if (this.currentTurnAccount === profileName) {
            this.currentTurnAccount = null;
            this.currentTurnRequests = 0;
            this.currentTurnTokens = 0;
        }
    }
    /**
     * Khóa tài khoản do Google policy block (TOS_VIOLATION / service disabled / verify account...).
     * Không đặt thời hạn tự mở lại: chỉ mở khi health-probe thành công, người dùng gỡ thủ công,
     * hoặc chuyển sang transport khác (Web Mode) thành công.
     */
    markPolicyBlocked(profileName, reason) {
        const s = this.getOrCreateStats(profileName);
        s.failedRequests += 1;
        s.isBanned = true;
        s.blockType = 'policy';
        s.cooldownUntil = undefined;
        this.manager.setBlockedAntigravity(profileName, true, undefined, 'policy', {
            reason: reason ? String(reason).slice(0, 500) : undefined
        });
        console.warn(`[Rotator] ⛔ Tài khoản [${profileName}] bị Google khóa theo chính sách (policy block${reason ? `: ${reason.slice(0, 120)}` : ''}). ` +
            'Không tự mở khóa theo thời gian — cần kháng nghị, kiểm tra lại, hoặc chuyển sang Web Mode / API Key.');
        if (this.currentTurnAccount === profileName) {
            this.currentTurnAccount = null;
            this.currentTurnRequests = 0;
            this.currentTurnTokens = 0;
        }
    }
    unbanAccount(profileName) {
        const s = this.stats.get(profileName);
        if (s) {
            s.isBanned = false;
            s.cooldownUntil = 0;
            s.blockType = undefined;
        }
        quotaTracker_1.quotaTracker.clearThrottled(profileName);
        this.manager.setBlockedAntigravity(profileName, false);
    }
    /**
     * Kiểm tra tài khoản có đang bị ban / hạn chế dịch vụ hay không.
     * - Policy block (`blockType === 'policy'`): khóa vĩnh viễn cho tới khi gỡ thủ công / probe OK / chuyển transport.
     * - Tạm khóa có thời hạn (`blockType === 'time'` hoặc legacy có `bannedUntil`): khi `now >= effectiveUntil` tự mở lại.
     * - Nếu bị gắn cờ `isBlockedAntigravity = true` mà không có `bannedUntil` (khóa thủ công) -> giữ khóa.
     */
    isAccountBanned(profile, now = Date.now()) {
        const s = this.stats.get(profile.name);
        const persistedBlocked = Boolean(profile.isBlockedAntigravity && BLOCKABLE_GOOGLE_TYPES.includes(profile.type));
        const inMemBanned = Boolean(s?.isBanned);
        if (!inMemBanned && !persistedBlocked) {
            return false;
        }
        const isPolicyBlock = s?.blockType === 'policy' || profile.blockType === 'policy';
        if (isPolicyBlock) {
            return true;
        }
        const effectiveUntil = Math.max(s?.cooldownUntil || 0, profile.bannedUntil || 0);
        if (effectiveUntil > 0 && now >= effectiveUntil) {
            // Hết thời hạn tạm khóa -> tự động mở lại
            if (s) {
                s.isBanned = false;
                s.cooldownUntil = 0;
                s.blockType = undefined;
            }
            if (profile.isBlockedAntigravity) {
                this.manager.setBlockedAntigravity(profile.name, false);
            }
            console.log(`[Rotator] ✓ Tài khoản [${profile.name}] đã hết thời hạn tạm khóa/ban, tự động mở lại vào vòng xoay.`);
            return false;
        }
        return true;
    }
    unbanAllAccounts() {
        const unbanned = [];
        const profiles = this.manager.listProfiles();
        for (const p of profiles) {
            const s = this.stats.get(p.name);
            if (s) {
                s.isBanned = false;
                s.cooldownUntil = 0;
                s.blockType = undefined;
                s.failedRequests = 0;
            }
            this.manager.setBlockedAntigravity(p.name, false);
            quotaTracker_1.quotaTracker.clearThrottled(p.name);
            unbanned.push(p.name);
        }
        console.log(`[Rotator] ✓ Đã khôi phục toàn bộ cổng (${unbanned.length} tài khoản). Tất cả tài khoản đã sẵn sàng.`);
        return { unbanned };
    }
    getAccountGuardStatus(profileName, config = this.getRotationConfig()) {
        const now = Date.now();
        const inFlight = this.inFlightCounts.get(profileName) || 0;
        const rawTs = this.recentRequestTimestamps.get(profileName) || [];
        const recentTs = rawTs.filter((t) => now - t < 60_000);
        if (recentTs.length !== rawTs.length) {
            this.recentRequestTimestamps.set(profileName, recentTs);
        }
        const rpmCount = recentTs.length;
        if (config.safeGuardEnabled === false) {
            return { guarded: false, inFlight, rpmCount };
        }
        const maxConc = config.maxConcurrentPerAccount ?? 1;
        if (inFlight >= maxConc) {
            return { guarded: true, reason: 'concurrency', inFlight, rpmCount };
        }
        const maxRpm = config.maxRpmPerAccount ?? 12;
        if (rpmCount >= maxRpm) {
            return { guarded: true, reason: 'rpm', inFlight, rpmCount };
        }
        const minPacingMs = (config.minPacingSeconds ?? 3) * 1000;
        const lastUsed = this.stats.get(profileName)?.lastUsedAt || 0;
        if (minPacingMs > 0 && lastUsed > 0 && now - lastUsed < minPacingMs) {
            return { guarded: true, reason: 'pacing', inFlight, rpmCount };
        }
        return { guarded: false, inFlight, rpmCount };
    }
    recordRequestDispatch(profileName) {
        const now = Date.now();
        const list = (this.recentRequestTimestamps.get(profileName) || []).filter((t) => now - t < 60_000);
        list.push(now);
        this.recentRequestTimestamps.set(profileName, list);
    }
    /**
     * Trả về danh sách tài khoản Antigravity ACP (`agy_acp`) đang bật và không bị khóa để AgyAcpPool xoay vòng.
     */
    getAvailableAgyAcpAccounts() {
        const descriptors = this.manager.listAgyAcpDescriptors();
        const summaries = new Map(this.manager.listProfiles().map((p) => [p.name, p]));
        const now = Date.now();
        return descriptors.filter((desc) => {
            if (this.disabledProfiles.has(desc.key))
                return false;
            const summary = summaries.get(desc.key);
            if (summary && this.isAccountBanned(summary, now))
                return false;
            return true;
        });
    }
    getAccountLastUsedMap() {
        const map = {};
        for (const [key, stat] of this.stats.entries()) {
            if (stat.lastUsedAt) {
                map[key] = stat.lastUsedAt;
            }
        }
        return map;
    }
    /**
     * Sắp xếp danh sách port cùng chứa 1 model (External Provider ext:* hoặc DeepSeek Web)
     * theo đúng chiến lược Switch (`round-robin`, `least-traffic`, `fallback`, `fixed`),
     * tôn trọng `disabledProfiles`, cooldown, `requestsPerTurn` và `preferredAccount` (Lưu phiên).
     */
    orderPoolPortKeys(poolScopeKey, portKeys, options) {
        if (!portKeys || portKeys.length === 0)
            return [];
        const now = Date.now();
        const config = this.getRotationConfig();
        const activeName = typeof this.manager.getActiveProfileName === 'function' ? this.manager.getActiveProfileName() : null;
        const isEligible = (key) => {
            if (this.disabledProfiles.has(key))
                return false;
            const st = this.stats.get(key);
            if (st?.isBanned)
                return false;
            if (st?.cooldownUntil && st.cooldownUntil > now)
                return false;
            if (quotaTracker_1.quotaTracker.getHealthScore(key) <= 0)
                return false;
            return true;
        };
        const eligible = portKeys.filter(isEligible);
        if (eligible.length === 0)
            return [];
        // Chế độ Cố Định (fixed): nếu cổng mặc định nằm trong nhóm port chứa model này -> ghim duy nhất cổng đó.
        // Nếu cổng ghim không khả dụng: strict trả rỗng (không nhảy cổng), resilient cho phép chọn cổng khác khả dụng.
        if (config.strategy === 'fixed' && activeName && portKeys.includes(activeName)) {
            if (eligible.includes(activeName)) {
                return [activeName];
            }
            if (config.fixedFallbackPolicy !== 'resilient') {
                return [];
            }
        }
        // Lưu phiên hội thoại (Sticky Session): ưu tiên giữ đúng cổng đang phục vụ phiên
        if (options?.preferredAccount && eligible.includes(options.preferredAccount)) {
            return [options.preferredAccount, ...eligible.filter((k) => k !== options.preferredAccount)];
        }
        // Chế độ Dự phòng (fallback): ưu tiên cổng mặc định (nếu có trong nhóm) lên #1
        if (config.strategy === 'fallback') {
            if (activeName && eligible.includes(activeName)) {
                return [activeName, ...eligible.filter((k) => k !== activeName)];
            }
            return eligible;
        }
        // Multi-turn lock (`requestsPerTurn > 1` / `tokensPerTurn`)
        const turn = this.poolTurns.get(poolScopeKey);
        if (config.requestsPerTurn > 1 &&
            turn &&
            eligible.includes(turn.account) &&
            turn.requests < config.requestsPerTurn &&
            turn.tokens < config.tokensPerTurn) {
            return [turn.account, ...eligible.filter((k) => k !== turn.account)];
        }
        if (config.strategy === 'least-traffic') {
            const usageTokens = tracker_1.usageTracker.getStats().tokensByAccount || {};
            const customTokens = options?.tokensByKey || {};
            return [...eligible].sort((a, b) => {
                const tokA = customTokens[a] ?? usageTokens[a] ?? 0;
                const tokB = customTokens[b] ?? usageTokens[b] ?? 0;
                if (tokA !== tokB)
                    return tokA - tokB;
                const lastA = this.stats.get(a)?.lastUsedAt || 0;
                const lastB = this.stats.get(b)?.lastUsedAt || 0;
                return lastA - lastB;
            });
        }
        // Mặc định / round-robin: xoay vòng tuần tự qua từng port chứa model này
        const cursor = (this.poolCursors.get(poolScopeKey) || 0) % eligible.length;
        this.poolCursors.set(poolScopeKey, (cursor + 1) % eligible.length);
        return [...eligible.slice(cursor), ...eligible.slice(0, cursor)];
    }
    recordPoolPortSuccess(poolScopeKey, portKey, tokensUsed = 0) {
        this.recordSuccess(portKey, tokensUsed);
        const cur = this.poolTurns.get(poolScopeKey);
        if (cur && cur.account === portKey) {
            cur.requests += 1;
            cur.tokens += tokensUsed;
        }
        else {
            this.poolTurns.set(poolScopeKey, { account: portKey, requests: 1, tokens: tokensUsed });
        }
    }
    async getAvailableAccounts(options) {
        const allowedTypes = options?.allowedTypes;
        const profiles = this.manager
            .listProfiles()
            .filter((p) => {
            if (allowedTypes)
                return allowedTypes.includes(p.type);
            // Mặc định luồng Google/Web không lẫn sang cổng Antigravity ACP hoặc DeepSeek Web
            return p.type !== 'agy_acp' && p.type !== 'deepseek_web_session';
        });
        const now = Date.now();
        const config = this.getRotationConfig();
        const isStrictFixed = config.strategy === 'fixed' && config.fixedFallbackPolicy !== 'resilient';
        const filterValid = (list) => list
            .filter((p) => {
            if (this.disabledProfiles.has(p.name))
                return false;
            if (p.type === 'web_session' && p.isExpired)
                return false;
            if (this.isAccountBanned(p, now) && !this.resolvePortTransport(p.name, now).viaFallback)
                return false;
            const s = this.stats.get(p.name);
            if (s?.cooldownUntil && s.cooldownUntil > now)
                return false;
            // Quota Check: Nếu tài khoản đang bị cạn hạn mức (health score = 0), tạm bỏ qua
            if (quotaTracker_1.quotaTracker.getHealthScore(p.name) <= 0)
                return false;
            return true;
        })
            .map((p) => p.name);
        const applySafeGuardOrder = (names) => {
            if (config.safeGuardEnabled === false || isStrictFixed || names.length === 0) {
                return names;
            }
            // Hard Guard: TUYỆT ĐỐI không đẩy request vào tài khoản đã chạm trần Concurrency hoặc RPM
            const withinHardCaps = names.filter((n) => {
                const st = this.getAccountGuardStatus(n, config);
                return st.reason !== 'concurrency' && st.reason !== 'rpm';
            });
            if (withinHardCaps.length === 0) {
                return [];
            }
            const unguarded = withinHardCaps.filter((n) => !this.getAccountGuardStatus(n, config).guarded);
            if (unguarded.length > 0) {
                return unguarded;
            }
            // Nếu chỉ vướng pacing (chưa chạm trần concurrency/RPM), ưu tiên tài khoản ít luồng song song nhất và nghỉ lâu nhất
            return [...withinHardCaps].sort((a, b) => {
                const infA = this.inFlightCounts.get(a) || 0;
                const infB = this.inFlightCounts.get(b) || 0;
                if (infA !== infB)
                    return infA - infB;
                const lastA = this.stats.get(a)?.lastUsedAt || 0;
                const lastB = this.stats.get(b)?.lastUsedAt || 0;
                return lastA - lastB;
            });
        };
        // Chế độ Cố Định (fixed): nếu cổng mặc định nằm trong danh sách ứng viên thì đánh giá trực tiếp cổng đó
        // (bao gồm cả web_session, không bị che khuất bởi nhóm directProfiles).
        const activeName = typeof this.manager.getActiveProfileName === 'function' ? this.manager.getActiveProfileName() : null;
        if (config.strategy === 'fixed' && activeName) {
            const pinnedProfile = profiles.find((p) => p.name === activeName);
            if (pinnedProfile) {
                const pinnedValid = filterValid([pinnedProfile]);
                // Cổng ghim khả dụng -> luôn ưu tiên cổng ghim.
                // Cổng ghim không khả dụng: strict khóa cứng (trả rỗng), resilient rơi xuống pool khả dụng khác.
                if (pinnedValid.length > 0 || isStrictFixed) {
                    return pinnedValid;
                }
            }
        }
        // Ưu tiên số 1: Chỉ xoay vòng trong nhóm tài khoản Direct API (OAuth / Token / API Key) tốc độ cao
        const directProfiles = profiles.filter((p) => p.type === 'oauth' || p.type === 'token' || p.type === 'api_key');
        const availableDirect = filterValid(directProfiles);
        if (availableDirect.length > 0) {
            const guardedDirect = applySafeGuardOrder(availableDirect);
            if (guardedDirect.length > 0) {
                return guardedDirect;
            }
        }
        // Dự phòng số 2: Chỉ khi không còn tài khoản Direct API nào khả dụng mới dùng tới Web Session (cùng pool Google)
        const availableAll = filterValid(profiles);
        if (availableAll.length > 0) {
            return applySafeGuardOrder(availableAll);
        }
        // TUYỆT ĐỐI KHÔNG bỏ qua cooldown 429 hay gọi lại tài khoản đang bị ban/chạm trần RPM!
        return [];
    }
    buildPinnedUnavailableError(activeName, activeProfile, now) {
        if (this.disabledProfiles.has(activeName)) {
            const err = new Error(`Chế độ Cố Định: Cổng mặc định [${activeName}] đang bị rút cáp/tắt. Vui lòng bật lại cổng này hoặc chọn cổng mặc định khác (không tự chuyển sang cổng khác).`);
            err.status = 503;
            return err;
        }
        if (this.isAccountBanned(activeProfile, now)) {
            const err = new Error(`Chế độ Cố Định: Cổng mặc định [${activeName}] đang bị khóa/ban. Vui lòng khôi phục hoặc đổi cổng mặc định (không tự chuyển sang cổng khác).`);
            err.status = 403;
            return err;
        }
        if (activeProfile.type === 'web_session' && activeProfile.isExpired) {
            const err = new Error(`Chế độ Cố Định: Phiên Web của cổng mặc định [${activeName}] đã hết hạn. Vui lòng đăng nhập lại hoặc đổi cổng mặc định.`);
            err.status = 401;
            return err;
        }
        const s = this.stats.get(activeName);
        const sUntil = s?.cooldownUntil || 0;
        const qUntil = quotaTracker_1.quotaTracker.getQuota(activeName)?.resetTimeMs || 0;
        const maxUntil = Math.max(sUntil, qUntil);
        if ((maxUntil > now) || quotaTracker_1.quotaTracker.getHealthScore(activeName) <= 0) {
            const remainSec = Math.max(1, Math.ceil((maxUntil - now) / 1000));
            const err = new Error(`Chế độ Cố Định: Cổng mặc định [${activeName}] đang trong Cooldown chống 429/hết quota (thử lại sau ~${remainSec}s, không tự chuyển sang cổng khác).`);
            err.status = 429;
            return err;
        }
        const err = new Error(`Chế độ Cố Định: Cổng mặc định [${activeName}] hiện không khả dụng (không tự chuyển sang cổng khác).`);
        err.status = 503;
        return err;
    }
    async getNextAccount(excludedAccounts = [], options) {
        const allowedTypes = options?.allowedTypes;
        const allProfiles = this.manager
            .listProfiles()
            .filter((p) => {
            if (allowedTypes)
                return allowedTypes.includes(p.type);
            return p.type !== 'agy_acp' && p.type !== 'deepseek_web_session';
        });
        if (allProfiles.length === 0) {
            if (allowedTypes && allowedTypes.length === 1 && allowedTypes[0] === 'api_key') {
                throw new Error('Strict Safe Mode đang bật: Không có tài khoản Google Official API Key (api_key) nào khả dụng và đã chặn rò rỉ xuống OAuth/CloudCode.');
            }
            throw new Error('Chưa có tài khoản nào được kết nối.');
        }
        const now = Date.now();
        const config = this.getRotationConfig();
        const activeName = typeof this.manager.getActiveProfileName === 'function' ? this.manager.getActiveProfileName() : null;
        const pinnedProfile = activeName ? allProfiles.find((p) => p.name === activeName) : undefined;
        const isStrictFixed = config.strategy === 'fixed' && config.fixedFallbackPolicy !== 'resilient';
        const isFixedPinned = isStrictFixed && Boolean(pinnedProfile);
        const availableNames = (await this.getAvailableAccounts(options)).filter((name) => !excludedAccounts.includes(name));
        if (isFixedPinned && (!availableNames.includes(activeName) || excludedAccounts.includes(activeName))) {
            throw this.buildPinnedUnavailableError(activeName, pinnedProfile, now);
        }
        if (availableNames.length === 0) {
            const bannedCount = allProfiles.filter((p) => this.isAccountBanned(p, now)).length;
            const coolingDown = allProfiles.filter((p) => {
                if (this.disabledProfiles.has(p.name) || this.isAccountBanned(p, now))
                    return false;
                const s = this.stats.get(p.name);
                return Boolean((s?.cooldownUntil && s.cooldownUntil > now) || quotaTracker_1.quotaTracker.getHealthScore(p.name) <= 0);
            });
            if (coolingDown.length > 0) {
                const remainCandidates = coolingDown.map((p) => {
                    const sUntil = this.stats.get(p.name)?.cooldownUntil || 0;
                    const qUntil = quotaTracker_1.quotaTracker.getQuota(p.name)?.resetTimeMs || 0;
                    return Math.max(sUntil, qUntil) - now;
                });
                const minRemainSec = Math.max(1, Math.ceil(Math.min(...remainCandidates) / 1000));
                const err = new Error(`Tất cả tài khoản hợp lệ đang trong thời gian nghỉ Cooldown chống 429/ban (thử lại sau ~${minRemainSec}s).`);
                err.status = 429;
                throw err;
            }
            const configCheck = this.getRotationConfig();
            const hardGuarded = allProfiles.filter((p) => {
                if (this.disabledProfiles.has(p.name) || this.isAccountBanned(p, now))
                    return false;
                const st = this.getAccountGuardStatus(p.name, configCheck);
                return st.reason === 'concurrency' || st.reason === 'rpm';
            });
            if (hardGuarded.length > 0) {
                const err = new Error('Rate-Limit Guard đang bảo vệ tài khoản: tất cả tài khoản đều đã chạm giới hạn RPM hoặc luồng song song (Concurrency).');
                err.status = 429;
                throw err;
            }
            if (bannedCount > 0) {
                throw new Error(`Tất cả tài khoản hợp lệ đã hết hoặc đang bị tạm khóa/ban (${bannedCount}/${allProfiles.length} tài khoản đang bị ban — hệ thống sẽ không gọi lại cho đến khi hết hạn ban hoặc được khôi phục).`);
            }
            throw new Error('Tất cả tài khoản hợp lệ trong pool đều đã được thử và gặp lỗi.');
        }
        let targetName;
        // Lưu phiên hội thoại (Sticky Session): ưu tiên giữ đúng cổng của phiên trước khi chưa bị fixed/lỗi
        const preferredAccount = !isStrictFixed &&
            options?.preferredAccount &&
            availableNames.includes(options.preferredAccount)
            ? options.preferredAccount
            : null;
        // Kiểm tra xem có cấu hình turn nhiều lượt liên tiếp không (requestsPerTurn > 1)
        // Khi đang ở chế độ Cố Định strict, luôn bỏ qua turn cũ để bám chặt cổng mặc định.
        const isMultiTurn = config.requestsPerTurn > 1;
        const canContinueCurrentTurn = !preferredAccount &&
            !isStrictFixed &&
            isMultiTurn &&
            this.currentTurnAccount &&
            availableNames.includes(this.currentTurnAccount) &&
            this.currentTurnRequests < config.requestsPerTurn &&
            this.currentTurnTokens < config.tokensPerTurn;
        if (preferredAccount) {
            targetName = preferredAccount;
        }
        else if (canContinueCurrentTurn) {
            targetName = this.currentTurnAccount;
            this.currentTurnRequests += 1;
        }
        else {
            // Bắt đầu lượt mới cho tài khoản tiếp theo
            const profileMap = new Map(allProfiles.map((p) => [p.name, p]));
            const getFastTier = (name) => {
                const t = profileMap.get(name)?.type;
                // Ưu tiên cổng kết nối trực tiếp API Google (OAuth / Token / API Key) tốc độ cao trước, Web Session Cookie sau
                if (t === 'oauth' || t === 'token' || t === 'api_key')
                    return 0;
                return 1;
            };
            if (config.strategy === 'least-traffic') {
                // Cân bằng tải theo lưu lượng: ưu tiên cổng tốc độ cao + chọn tài khoản có tổng token ít nhất
                const usage = tracker_1.usageTracker.getStats();
                const sortedByTraffic = [...availableNames].sort((a, b) => {
                    const tierDiff = getFastTier(a) - getFastTier(b);
                    if (tierDiff !== 0)
                        return tierDiff;
                    const tokensA = usage.tokensByAccount[a] || 0;
                    const tokensB = usage.tokensByAccount[b] || 0;
                    if (tokensA !== tokensB)
                        return tokensA - tokensB;
                    // Nếu bằng token, ưu tiên tài khoản chưa dùng gần đây
                    const statA = this.stats.get(a)?.lastUsedAt || 0;
                    const statB = this.stats.get(b)?.lastUsedAt || 0;
                    return statA - statB;
                });
                targetName = sortedByTraffic[0];
            }
            else if (config.strategy === 'fixed') {
                targetName =
                    pinnedProfile && availableNames.includes(activeName)
                        ? activeName
                        : availableNames[0];
            }
            else if (config.strategy === 'fallback') {
                targetName = activeName && availableNames.includes(activeName) ? activeName : availableNames[0];
            }
            else {
                // Round-robin thông minh có Quota Health Check: Sắp xếp các tài khoản theo Health Score giảm dần
                const sortedByHealth = [...availableNames].sort((a, b) => {
                    return quotaTracker_1.quotaTracker.getHealthScore(b) - quotaTracker_1.quotaTracker.getHealthScore(a);
                });
                this.currentIndex = this.currentIndex % sortedByHealth.length;
                targetName = sortedByHealth[this.currentIndex];
                this.currentIndex = (this.currentIndex + 1) % sortedByHealth.length;
            }
            this.currentTurnAccount = targetName;
            this.currentTurnRequests = 1;
            this.currentTurnTokens = 0;
        }
        const resolvedTransport = this.resolvePortTransport(targetName, now);
        if (resolvedTransport.viaFallback && resolvedTransport.effectiveProfile !== targetName) {
            const fallbackData = await this.manager.getTokenForProfile(resolvedTransport.effectiveProfile);
            const lastLog = this.lastFallbackLogAt.get(targetName) || 0;
            if (now - lastLog > 60000) {
                this.lastFallbackLogAt.set(targetName, now);
                console.log(`[PortHealth] Cổng [${targetName}] đang bị khóa/ban — tự động định tuyến qua transport dự phòng [${resolvedTransport.effectiveProfile}] (${resolvedTransport.transport}).`);
            }
            return {
                profile: targetName,
                email: allProfiles.find((p) => p.name === targetName)?.email || fallbackData.email,
                type: fallbackData.type,
                apiKey: fallbackData.apiKey,
                cookies: fallbackData.cookies,
                deviceProfile: fallbackData.deviceProfile,
                access_token: fallbackData.access_token,
                expiry_date: fallbackData.expiry_date
            };
        }
        const tokenData = await this.manager.getTokenForProfile(targetName);
        return {
            profile: tokenData.profile,
            email: tokenData.email,
            type: tokenData.type,
            apiKey: tokenData.apiKey,
            cookies: tokenData.cookies,
            deviceProfile: tokenData.deviceProfile,
            access_token: tokenData.access_token,
            expiry_date: tokenData.expiry_date
        };
    }
    async executeWithFailover(fn, options) {
        const config = this.getRotationConfig();
        const activeName = typeof this.manager.getActiveProfileName === 'function' ? this.manager.getActiveProfileName() : null;
        const allMatchingProfiles = this.manager
            .listProfiles()
            .filter((p) => {
            if (options?.allowedTypes)
                return options.allowedTypes.includes(p.type);
            return p.type !== 'agy_acp' && p.type !== 'deepseek_web_session';
        });
        const pinnedProfile = activeName ? allMatchingProfiles.find((p) => p.name === activeName) : undefined;
        const isStrictFixed = config.strategy === 'fixed' && config.fixedFallbackPolicy !== 'resilient';
        const isFixedPinned = isStrictFixed && Boolean(pinnedProfile);
        const validAvailable = await this.getAvailableAccounts(options);
        if (isFixedPinned && !validAvailable.includes(activeName)) {
            throw this.buildPinnedUnavailableError(activeName, pinnedProfile, Date.now());
        }
        if (validAvailable.length === 0) {
            if (options?.allowedTypes && options.allowedTypes.length > 0) {
                throw new Error('Strict Safe Mode đang bật: Không có tài khoản loại hợp lệ (api_key) nào khả dụng. Đã chặn tuyệt đối rò rỉ sang Google CloudCode OAuth/Token.');
            }
            const allProfiles = allMatchingProfiles;
            const now = Date.now();
            const coolingDown = allProfiles.filter((p) => {
                if (this.disabledProfiles.has(p.name) || this.isAccountBanned(p, now))
                    return false;
                const s = this.stats.get(p.name);
                return Boolean((s?.cooldownUntil && s.cooldownUntil > now) || quotaTracker_1.quotaTracker.getHealthScore(p.name) <= 0);
            });
            if (coolingDown.length > 0) {
                const remainCandidates = coolingDown.map((p) => {
                    const sUntil = this.stats.get(p.name)?.cooldownUntil || 0;
                    const qUntil = quotaTracker_1.quotaTracker.getQuota(p.name)?.resetTimeMs || 0;
                    return Math.max(sUntil, qUntil) - now;
                });
                const minRemainSec = Math.max(1, Math.ceil(Math.min(...remainCandidates) / 1000));
                const err = new Error(`Tất cả tài khoản khả dụng đang trong Cooldown chống 429/ban (thử lại sau ~${minRemainSec}s).`);
                err.status = 429;
                throw err;
            }
            const configCheck = this.getRotationConfig();
            const hardGuarded = allProfiles.filter((p) => {
                if (this.disabledProfiles.has(p.name) || this.isAccountBanned(p, now))
                    return false;
                const st = this.getAccountGuardStatus(p.name, configCheck);
                return st.reason === 'concurrency' || st.reason === 'rpm';
            });
            if (hardGuarded.length > 0) {
                const err = new Error('Rate-Limit Guard đang bảo vệ tài khoản: tất cả tài khoản đều đã chạm giới hạn RPM hoặc luồng song song (Concurrency).');
                err.status = 429;
                throw err;
            }
            const bannedCount = allProfiles.filter((p) => this.isAccountBanned(p, now)).length;
            if (bannedCount > 0) {
                throw new Error(`Tất cả tài khoản Google khả dụng đều đang bị khóa/ban hoặc tắt (${bannedCount}/${allProfiles.length} tài khoản đang bị ban — hệ thống sẽ không gọi lại cho đến khi hết hạn ban hoặc được khôi phục).`);
            }
            throw new Error('Không có tài khoản nào khả dụng trong pool.');
        }
        let maxAttempts = isFixedPinned ? 1 : Math.max(1, validAvailable.length);
        const triedAccounts = [];
        const fallbackRetryUsed = new Set();
        let lastError = null;
        let notFoundCount = 0;
        let thirdPartyQuotaCount = 0;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            let creds;
            try {
                creds = await this.getNextAccount(triedAccounts, options);
            }
            catch (err) {
                const remaining = validAvailable.filter((n) => !triedAccounts.includes(n));
                if (remaining.length > 0) {
                    const badAccount = remaining[0];
                    triedAccounts.push(badAccount);
                    this.markCooldown(badAccount, 120);
                    console.warn(`[Failover] Không lấy được token cho [${badAccount}]: ${err.message}. Thử tài khoản khác...`);
                    continue;
                }
                throw lastError || err;
            }
            triedAccounts.push(creds.profile);
            this.currentlyServingAccount = creds.profile;
            this.lastServedAt = Date.now();
            this.recordRequestDispatch(creds.profile);
            this.inFlightCounts.set(creds.profile, (this.inFlightCounts.get(creds.profile) || 0) + 1);
            try {
                const result = await fn(creds);
                // Note: tokens used will be updated when usage is recorded
                this.consecutive429s.set(creds.profile, 0);
                this.recordSuccess(creds.profile);
                return { result, accountUsed: creds.profile };
            }
            catch (err) {
                lastError = err;
                const errMsg = err.message || '';
                console.warn(`[Failover] Tài khoản [${creds.profile}] thất bại (${err.status || ''} ${errMsg.slice(0, 100)}). Chuyển tài khoản...`);
                // Nếu lỗi HTTP 400 invalid_request_error (do payload hoặc model không được Google hỗ trợ),
                // ngắt ngay để chuyển sang model dự phòng tiếp theo thay vì thử lặp lại trên các tài khoản khác!
                if (err.status === 400 && (errMsg.includes('invalid_request') || errMsg.includes('INVALID_ARGUMENT'))) {
                    throw err;
                }
                // Nếu lỗi HTTP 404 (Requested entity was not found):
                // Có thể do tài khoản cụ thể chưa được onboard/hỗ trợ trên project CloudCode, HOẶC do model không tồn tại.
                // Do đó chỉ ngắt sớm sang model tiếp theo khi có >= 2 tài khoản khác nhau cùng báo 404;
                // ở tài khoản đầu tiên gặp 404, đặt cooldown ngắn (đồng thời giải phóng currentTurnAccount) và thử sang tài khoản kế tiếp.
                if (err.status === 404 || errMsg.includes('Requested entity was not found')) {
                    notFoundCount += 1;
                    if (this.currentTurnAccount === creds.profile) {
                        this.currentTurnAccount = null;
                        this.currentTurnRequests = 0;
                        this.currentTurnTokens = 0;
                    }
                    if (notFoundCount >= 2 || attempt >= maxAttempts - 1) {
                        throw err;
                    }
                    this.markCooldown(creds.profile, 120);
                    continue;
                }
                // Nếu tài khoản web_session bị lỗi HTTP 302 Cookie hết hạn, phạt cooldown dài 30 phút để không làm chậm các request sau
                if (errMsg.includes('HTTP 302') || errMsg.includes('kiểm tra lại Cookie')) {
                    this.markCooldown(creds.profile, 1800);
                    continue;
                }
                const classification = (0, antigravityErrorClassifier_1.classifyAntigravityError)(err.status, errMsg);
                const errMsgLower = errMsg.toLowerCase();
                const isInsufficientScope = errMsgLower.includes('insufficient authentication scopes');
                if (classification.isPolicyBlock) {
                    // Policy block (TOS_VIOLATION / service disabled / verify account...):
                    // khóa vĩnh viễn cho tới khi kháng nghị / probe OK / chuyển transport — KHÔNG tự mở sau 24h.
                    this.markPolicyBlocked(creds.profile, classification.reason);
                    // Nếu port có transport dự phòng hợp lệ -> thử lại ngay qua transport dự phòng (tối đa 1 lần/port).
                    const resolvedNow = this.resolvePortTransport(creds.profile, Date.now());
                    if (resolvedNow.viaFallback && resolvedNow.effectiveProfile !== creds.profile) {
                        if (!fallbackRetryUsed.has(creds.profile)) {
                            fallbackRetryUsed.add(creds.profile);
                            triedAccounts.pop();
                            maxAttempts += 1;
                            continue;
                        }
                        // Transport dự phòng cũng bị policy block -> khóa luôn profile dự phòng
                        this.markPolicyBlocked(resolvedNow.effectiveProfile, classification.reason);
                    }
                    // KHÔNG tự động bật cửa sổ Chrome chạy ngầm khi request gặp 403 TOS_VIOLATION:
                    // Việc auto-spawn Chrome bất ngờ dễ gây kẹt phiên "Đang có tiến trình đăng nhập Web Mode khác đang mở"
                    // khi người dùng chủ động bấm "Chuyển Sang Gemini Web Mode (1-Click)" trên Dashboard.
                }
                else if (isInsufficientScope) {
                    this.markCooldown(creds.profile, 3600);
                    console.warn(`[Rotator] ⚠️ Tài khoản [${creds.profile}] thiếu quyền OAuth Scope (403 insufficient authentication scopes). Tạm nghỉ 60 phút — cần đăng nhập lại với đủ scope hoặc chuyển sang API Key.`);
                }
                else if (classification.type === 'auth') {
                    console.warn(`[Failover] Tài khoản [${creds.profile}] gặp lỗi xác thực (401/Expired). Kích hoạt làm mới token...`);
                    try {
                        await this.manager.getTokenForProfile(creds.profile, true);
                    }
                    catch (refErr) {
                        console.warn(`[Failover] Không thể tự động làm mới token cho [${creds.profile}]: ${refErr.message}`);
                    }
                    this.markCooldown(creds.profile, 30);
                }
                else {
                    // quota / eligibility / network: tạm cooldown, không khóa vĩnh viễn
                    const isThirdPartyQuota = err.status === 429 && errMsg.includes('Third-party quota reached');
                    let cooldownTime = 20;
                    if (err.status === 429) {
                        if (isThirdPartyQuota) {
                            cooldownTime = 60;
                        }
                        else {
                            // Soft Circuit Breaker: Tăng thời gian nghỉ dần khi tài khoản dính 429 liên tiếp (60s -> 120s -> 240s -> 300s)
                            const count429 = (this.consecutive429s.get(creds.profile) || 0) + 1;
                            this.consecutive429s.set(creds.profile, count429);
                            cooldownTime = Math.min(300, 60 * Math.pow(2, count429 - 1));
                        }
                    }
                    this.markCooldown(creds.profile, cooldownTime);
                    // Nếu 2 tài khoản liên tiếp cùng báo hết Third-party quota (vd Claude), ngắt sớm để chuyển sang Gemini ngay (< 0.8s)
                    if (isThirdPartyQuota) {
                        thirdPartyQuotaCount += 1;
                        if (thirdPartyQuotaCount >= 2) {
                            throw err;
                        }
                    }
                }
                if (attempt < maxAttempts - 1) {
                    continue;
                }
            }
            finally {
                const currentInFlight = this.inFlightCounts.get(creds.profile) || 1;
                this.inFlightCounts.set(creds.profile, Math.max(0, currentInFlight - 1));
            }
        }
        throw lastError || new Error('Đã thử tất cả các tài khoản nhưng không tài khoản nào khả dụng.');
    }
}
exports.AccountRotator = AccountRotator;
