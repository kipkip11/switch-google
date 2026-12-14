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
exports.ProfileManager = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const child_process_1 = require("child_process");
const storage_1 = require("../auth/storage");
const oauth_1 = require("../auth/oauth");
const antigravityErrorClassifier_1 = require("../services/antigravityErrorClassifier");
const portHealth_1 = require("../services/portHealth");
const freeProxyPool_1 = require("../services/freeProxyPool");
const agyAcpPool_1 = require("../services/agyAcpPool");
const deepseekWebClient_1 = require("../services/deepseekWebClient");
function maskDeepSeekSecret(value) {
    const raw = String(value || '');
    if (!raw)
        return '';
    if (raw.length <= 8)
        return '••••';
    return `••••${raw.slice(-4)}`;
}
function countCookiePairs(cookieHeader) {
    if (!cookieHeader)
        return 0;
    return cookieHeader
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean).length;
}
class ProfileManager {
    storage;
    oauthHandler;
    tokenCache = new Map();
    constructor(storage) {
        this.storage = storage || new storage_1.ProfileStorage();
        this.oauthHandler = new oauth_1.GoogleOAuthHandler();
    }
    getStorage() {
        return this.storage;
    }
    getApiKeys() {
        return this.storage.getApiKeys();
    }
    createApiKey(name) {
        return this.storage.createApiKey(name);
    }
    deleteApiKey(id) {
        return this.storage.deleteApiKey(id);
    }
    touchApiKey(key) {
        this.storage.touchApiKey(key);
    }
    getCombos() {
        return this.storage.getCombos();
    }
    createCombo(name, strategy, models, options) {
        return this.storage.createCombo(name, strategy, models, options);
    }
    updateCombo(id, updates) {
        return this.storage.updateCombo(id, updates);
    }
    addModelToCombo(comboId, model) {
        return this.storage.addModelToCombo(comboId, model);
    }
    removeModelFromCombo(comboId, model) {
        return this.storage.removeModelFromCombo(comboId, model);
    }
    deleteCombo(id) {
        return this.storage.deleteCombo(id);
    }
    setActiveModelInCombo(comboId, model) {
        return this.storage.setActiveModelInCombo(comboId, model);
    }
    setSystemActiveCombo(comboId, active = true) {
        return this.storage.setSystemActiveCombo(comboId, active);
    }
    getActiveSystemCombo() {
        return this.storage.getActiveSystemCombo();
    }
    getDirectLinkModel() {
        try {
            const val = this.storage.getSqlite().getSetting('direct_link_model', 'ide-default');
            return val && val.trim() ? val.trim() : 'ide-default';
        }
        catch (_) {
            return 'ide-default';
        }
    }
    setDirectLinkModel(model) {
        const normalized = model && model.trim() ? model.trim() : 'ide-default';
        try {
            this.storage.getSqlite().setSetting('direct_link_model', normalized);
        }
        catch (_) { }
        return normalized;
    }
    listProfiles() {
        const data = this.storage.load();
        const result = [];
        for (const [name, prof] of Object.entries(data.profiles)) {
            const type = prof.type || (prof.apiKey ? 'api_key' : 'oauth');
            let isExpired = false;
            let expiresAt = 'Không hết hạn';
            if (type === 'api_key') {
                expiresAt = 'API Key Vĩnh Viễn';
            }
            else if (type === 'deepseek_web_session') {
                // Session web DeepSeek: không có expiry_date, chỉ mất hiệu lực khi user đăng xuất/đổi mật khẩu
                expiresAt = 'Session Web (không hết hạn)';
            }
            else if (prof.tokens.expiry_date) {
                isExpired = prof.tokens.expiry_date <= Date.now();
                expiresAt = new Date(prof.tokens.expiry_date).toLocaleString();
            }
            result.push({
                name,
                email: prof.email,
                type,
                isActive: data.activeProfile === name,
                isExpired,
                expiresAt,
                isBlockedAntigravity: prof.isBlockedAntigravity || false,
                bannedUntil: prof.bannedUntil,
                blockType: prof.blockType,
                blockReason: prof.blockReason,
                blockedAt: prof.blockedAt,
                appealSubmittedAt: prof.appealSubmittedAt,
                nextProbeAt: prof.nextProbeAt,
                probeCount: prof.probeCount,
                fallbackProfile: prof.fallbackProfile,
                originalType: prof.originalType,
                planTier: prof.planTier,
                planExpiresAt: prof.planExpiresAt,
                deviceProfile: prof.deviceProfile,
                tokens: prof.tokens,
                createdAt: new Date(prof.createdAt).toLocaleString()
            });
        }
        return result;
    }
    getActiveProfileName() {
        const data = this.storage.load();
        return data.activeProfile;
    }
    setActiveProfile(name) {
        const data = this.storage.load();
        if (name.startsWith('ext:')) {
            // External Provider Port
            data.activeProfile = name;
            this.storage.save(data);
            return;
        }
        if (!data.profiles[name]) {
            throw new Error(`Profile '${name}' không tồn tại trong danh sách.`);
        }
        data.activeProfile = name;
        this.storage.save(data);
    }
    getRawProfile(name) {
        const data = this.storage.load();
        return data.profiles[name] || null;
    }
    setBlockedAntigravity(profileName, blocked, bannedUntil, blockType, meta) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (prof) {
            const now = Date.now();
            if (blocked) {
                const resolvedType = blockType || (bannedUntil ? 'time' : 'policy');
                prof.isBlockedAntigravity = true;
                prof.blockType = resolvedType;
                // Policy block không bao giờ tự hết hạn theo thời gian
                prof.bannedUntil = resolvedType === 'policy' ? undefined : bannedUntil;
                prof.blockedAt = meta?.blockedAt ?? prof.blockedAt ?? now;
                if (meta?.reason !== undefined) {
                    prof.blockReason = meta.reason ? String(meta.reason).slice(0, 500) : undefined;
                }
                if (resolvedType === 'policy') {
                    const nextProbeCount = meta?.probeCount !== undefined ? meta.probeCount : (prof.probeCount || 0);
                    prof.probeCount = nextProbeCount;
                    prof.nextProbeAt = meta?.nextProbeAt !== undefined ? meta.nextProbeAt : (0, portHealth_1.computeNextProbeAt)(now, nextProbeCount);
                }
                else {
                    prof.nextProbeAt = undefined;
                }
            }
            else {
                prof.isBlockedAntigravity = false;
                prof.bannedUntil = undefined;
                prof.blockType = undefined;
                prof.blockReason = undefined;
                prof.blockedAt = undefined;
                prof.appealSubmittedAt = undefined;
                prof.nextProbeAt = undefined;
                prof.probeCount = undefined;
            }
            prof.updatedAt = now;
            data.profiles[profileName] = prof;
            this.storage.save(data);
        }
    }
    /**
     * Gắn / gỡ transport dự phòng cho một port (profile api_key / web_session / oauth / token khác).
     * Khi port chính bị policy block, hệ thống sẽ tự động định tuyến request qua fallbackProfile này.
     */
    setFallbackProfile(profileName, fallbackProfile) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (!prof) {
            throw new Error(`Profile '${profileName}' không tồn tại.`);
        }
        const target = String(fallbackProfile || '').trim();
        if (!target) {
            prof.fallbackProfile = undefined;
            prof.updatedAt = Date.now();
            data.profiles[profileName] = prof;
            this.storage.save(data);
            return prof;
        }
        if (target === profileName) {
            throw new Error('Cổng dự phòng không thể trùng với chính cổng này.');
        }
        const fallback = data.profiles[target];
        if (!fallback) {
            throw new Error(`Profile dự phòng '${target}' không tồn tại.`);
        }
        if (!portHealth_1.FALLBACK_TRANSPORT_TYPES.includes((fallback.type || 'oauth'))) {
            throw new Error(`Profile '${target}' loại '${fallback.type || 'oauth'}' không thể dùng làm transport dự phòng (chỉ hỗ trợ api_key, web_session, oauth, token).`);
        }
        if (fallback.type === 'web_session' && !fallback.cookies) {
            throw new Error(`Profile Web '${target}' chưa có cookie phiên, không thể dùng làm dự phòng.`);
        }
        prof.fallbackProfile = target;
        prof.updatedAt = Date.now();
        data.profiles[profileName] = prof;
        this.storage.save(data);
        return prof;
    }
    /** Đánh dấu người dùng đã gửi kháng nghị (appeal) lên Google cho port đang policy block. */
    markAppealed(profileName) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (!prof) {
            throw new Error(`Profile '${profileName}' không tồn tại.`);
        }
        const now = Date.now();
        prof.appealSubmittedAt = now;
        if (prof.blockType === 'policy' || prof.isBlockedAntigravity) {
            // Hẹn probe lại sau 24h kể từ lúc gửi appeal (không khóa cứng vĩnh viễn việc kiểm tra thủ công)
            prof.nextProbeAt = now + 24 * 60 * 60 * 1000;
        }
        prof.updatedAt = now;
        data.profiles[profileName] = prof;
        this.storage.save(data);
        return prof;
    }
    /** Ghi nhận một lần probe policy thất bại và tăng backoff probe nền (6h → 24h → 72h → 7d). */
    recordPolicyProbeFailure(profileName, reason) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (!prof || !prof.isBlockedAntigravity)
            return;
        const now = Date.now();
        const nextCount = (prof.probeCount || 0) + 1;
        prof.probeCount = nextCount;
        prof.nextProbeAt = (0, portHealth_1.computeNextProbeAt)(now, nextCount);
        if (reason)
            prof.blockReason = String(reason).slice(0, 500);
        prof.updatedAt = now;
        data.profiles[profileName] = prof;
        this.storage.save(data);
    }
    updateDeviceProfile(profileName, deviceProfile) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (!prof)
            return null;
        if (!deviceProfile) {
            prof.deviceProfile = undefined;
        }
        else {
            const merged = {
                ...(prof.deviceProfile || {}),
                ...deviceProfile
            };
            // Xóa các trường chuỗi rỗng để fallback gọn gàng
            if (merged.proxyUrl !== undefined && String(merged.proxyUrl).trim() === '') {
                delete merged.proxyUrl;
            }
            else if (merged.proxyUrl !== undefined) {
                merged.proxyUrl = String(merged.proxyUrl).trim();
            }
            if (merged.userAgent !== undefined && String(merged.userAgent).trim() === '') {
                delete merged.userAgent;
            }
            else if (merged.userAgent !== undefined) {
                merged.userAgent = String(merged.userAgent).trim();
            }
            if (merged.changelist !== undefined && String(merged.changelist).trim() === '') {
                delete merged.changelist;
            }
            else if (merged.changelist !== undefined) {
                merged.changelist = String(merged.changelist).trim();
            }
            prof.deviceProfile = merged;
        }
        prof.updatedAt = Date.now();
        data.profiles[profileName] = prof;
        this.storage.save(data);
        this.tokenCache.delete(profileName);
        return prof;
    }
    /**
     * Tự động gán vân tay thiết bị (OS/CPU/CL/User-Agent) riêng cho port nếu chưa có.
     * BẢO MẬT CHỐNG BAN: Mặc định TẮT tự động tải/gán Proxy miễn phí công khai từ GitHub
     * vì các proxy công khai dễ bị dính blacklist Google Anti-Abuse, gây lỗi lệch IP (Split-IP)
     * và rủi ro rò rỉ token. Chỉ tìm proxy miễn phí khi có `allowFreeProxy: true` hoặc `candidatesOverride`.
     */
    async ensureAutoDeviceAndFreeProxy(profileName, options) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (!prof)
            return null;
        const existingDp = prof.deviceProfile || {};
        const needFingerprint = !existingDp.osType || !existingDp.arch || !existingDp.changelist;
        const freeProxyAllowed = Boolean(options?.allowFreeProxy || options?.candidatesOverride);
        const needProxy = freeProxyAllowed && (options?.forceNewProxy || !existingDp.proxyUrl || existingDp.proxyUrl.trim() === '');
        if (!needFingerprint && !needProxy) {
            return prof;
        }
        const nextDp = { ...existingDp };
        if (needFingerprint) {
            const fp = (0, freeProxyPool_1.generateRandomDeviceFingerprint)();
            nextDp.osType = fp.osType;
            nextDp.arch = fp.arch;
            nextDp.changelist = fp.changelist;
            nextDp.userAgent = fp.userAgent;
        }
        if (needProxy) {
            try {
                const usedProxies = Object.values(data.profiles)
                    .filter((p) => (options?.forceNewProxy || p.name !== profileName) && p.deviceProfile?.proxyUrl)
                    .map((p) => String(p.deviceProfile.proxyUrl).trim());
                const found = await (0, freeProxyPool_1.findWorkingFreeProxy)({
                    excludeProxies: usedProxies,
                    candidatesOverride: options?.candidatesOverride,
                    probeFn: options?.probeFn
                });
                if (found?.proxyUrl) {
                    nextDp.proxyUrl = found.proxyUrl;
                    console.log(`[Auto-Proxy] ✓ Đã tự động gán Proxy miễn phí [${found.proxyUrl}] (IP: ${found.publicIp || '?'}, ${found.latencyMs ?? '?'}ms) & thiết bị (${nextDp.osType}/${nextDp.arch}) cho port [${profileName}].`);
                }
                else {
                    console.warn(`[Auto-Proxy] Chưa tìm được proxy miễn phí khả dụng lúc này cho [${profileName}], giữ nguyên vân tay thiết bị riêng (${nextDp.osType}/${nextDp.arch}).`);
                }
            }
            catch (err) {
                console.warn(`[Auto-Proxy] Lỗi khi tìm proxy tự động cho [${profileName}]: ${err?.message || err}`);
            }
        }
        return this.updateDeviceProfile(profileName, nextDp);
    }
    async checkAntigravityHealth(accessToken) {
        try {
            const res = await fetch('https://daily-cloudcode-pa.googleapis.com/v1internal:generateContent', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'antigravity/cli/1.3.3 (aidev_client; os_type=darwin; arch=arm64; cl=996823801; auth_method=consumer)',
                    'X-Goog-Api-Client': 'gl-go/1.22.0 gdcl/0.180.0',
                    'Authorization': `Bearer ${accessToken}`
                },
                body: JSON.stringify({
                    project: 'aicode-consumers',
                    model: 'gemini-3-flash',
                    userAgent: 'antigravity',
                    request: {
                        contents: [{ role: 'user', parts: [{ text: 'ping' }] }]
                    }
                })
            });
            if (res.ok) {
                return { ok: true, status: 200 };
            }
            const text = await res.text();
            return { ok: false, status: res.status, message: text };
        }
        catch (err) {
            return { ok: false, status: 500, message: err.message };
        }
    }
    async detectSubscriptionTier(profileName) {
        const raw = this.getRawProfile(profileName);
        if (!raw || (raw.type !== 'oauth' && raw.type !== 'token')) {
            return null;
        }
        const tokenData = await this.getTokenForProfile(profileName);
        if (!tokenData?.access_token) {
            return null;
        }
        const res = await fetch('https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'antigravity/cli/1.3.3 (aidev_client; os_type=darwin; arch=arm64; cl=996823801; auth_method=consumer)',
                'X-Goog-Api-Client': 'gl-go/1.22.0 gdcl/0.180.0',
                'Authorization': `Bearer ${tokenData.access_token}`
            },
            body: JSON.stringify({
                metadata: {
                    ideType: 'IDE_UNSPECIFIED',
                    platform: 'PLATFORM_UNSPECIFIED',
                    pluginType: 'GEMINI'
                }
            })
        });
        if (!res.ok) {
            return null;
        }
        const data = await res.json();
        const tierObj = data?.paidTier || data?.currentTier || {};
        const tierId = String(tierObj.id || 'unknown');
        const rawName = String(tierObj.name || '');
        let planTier = rawName || 'Free';
        if (tierId === 'g1-pro-tier' || rawName.toLowerCase().includes('ai pro')) {
            planTier = 'Google AI Pro';
        }
        else if (tierId === 'g1-ultra-tier' || rawName.toLowerCase().includes('ai ultra')) {
            planTier = 'Google AI Ultra';
        }
        else if (tierId === 'standard-tier') {
            planTier = 'Gemini Code Assist Standard';
        }
        else if (tierId === 'enterprise-tier') {
            planTier = 'Gemini Code Assist Enterprise';
        }
        else if (tierId === 'free-tier') {
            planTier = 'Free';
        }
        const sqlite = this.storage.getSqlite();
        const prof = sqlite.getProfile(profileName);
        if (prof) {
            prof.planTier = planTier;
            prof.updatedAt = Date.now();
            sqlite.saveProfile(prof);
        }
        return {
            profile: profileName,
            planTier,
            tierId,
            upgradeUri: tierObj.upgradeSubscriptionUri || data?.upgradeSubscriptionUri
        };
    }
    upgradeOauthToWebSession(profileName, cookies, email) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (!prof) {
            throw new Error(`Profile '${profileName}' không tồn tại.`);
        }
        const now = Date.now();
        // Bảo toàn transport + token gốc để có thể khôi phục lại OAuth/Token sau khi kháng nghị thành công
        if (prof.type !== 'web_session') {
            if (!prof.originalType) {
                prof.originalType = prof.type || 'oauth';
            }
            if (!prof.originalTokens && prof.tokens && prof.tokens.access_token && prof.tokens.access_token !== 'web_session_cookie') {
                prof.originalTokens = { ...prof.tokens };
            }
        }
        prof.type = 'web_session';
        prof.cookies = cookies.trim();
        prof.isBlockedAntigravity = false;
        prof.bannedUntil = undefined;
        prof.blockType = undefined;
        if (email && email.trim()) {
            prof.email = email.trim();
        }
        prof.updatedAt = now;
        data.profiles[profileName] = prof;
        this.storage.save(data);
        this.tokenCache.delete(profileName);
        return prof;
    }
    /**
     * Khôi phục lại transport OAuth/Token gốc cho một profile đang ở Web Mode
     * (dùng sau khi tài khoản được Google kháng nghị / mở khóa trở lại).
     */
    restoreOauthFromWebSession(profileName) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (!prof) {
            throw new Error(`Profile '${profileName}' không tồn tại.`);
        }
        if (prof.type !== 'web_session') {
            throw new Error(`Profile '${profileName}' hiện không ở Web Mode (type=${prof.type || 'oauth'}), không cần khôi phục.`);
        }
        const restoredTokens = prof.originalTokens || prof.tokens;
        if (!restoredTokens || !restoredTokens.access_token || restoredTokens.access_token === 'web_session_cookie') {
            throw new Error(`Profile '${profileName}' không còn token OAuth/Token gốc để khôi phục. Vui lòng đăng nhập lại bằng OAuth hoặc thêm token mới.`);
        }
        const restoredType = prof.originalType || (restoredTokens.refresh_token ? 'oauth' : 'token');
        prof.type = restoredType;
        prof.tokens = restoredTokens;
        prof.originalType = undefined;
        prof.originalTokens = undefined;
        // Xóa cookies để getTokenForProfile không đi nhầm nhánh web_session
        prof.cookies = undefined;
        prof.isBlockedAntigravity = false;
        prof.bannedUntil = undefined;
        prof.blockType = undefined;
        prof.updatedAt = Date.now();
        data.profiles[profileName] = prof;
        this.storage.save(data);
        this.tokenCache.delete(profileName);
        return prof;
    }
    async loginAndSave(profileName) {
        const data = this.storage.load();
        const { tokens, email } = await this.oauthHandler.authorizeInteractive();
        // Tự động dùng chính email của tài khoản Google nếu không truyền profileName
        const resolvedName = profileName && profileName.trim().length > 0 ? profileName.trim() : email;
        // Kiểm tra ngay tài khoản có bị Google chặn CloudCode/Antigravity không (chỉ policy block mới tính là bị chặn)
        let isBlockedAntigravity = false;
        if (tokens.access_token) {
            const health = await this.checkAntigravityHealth(tokens.access_token);
            if (!health.ok) {
                const cls = (0, antigravityErrorClassifier_1.classifyAntigravityError)(health.status, health.message);
                isBlockedAntigravity = cls.isPolicyBlock;
            }
        }
        // Nếu bị Google chặn Antigravity, tự động kích hoạt luồng Web Mode để cứu tài khoản ngay lập tức
        if (isBlockedAntigravity) {
            console.log(`[OAuth Auto-Heal] ⚠️ Tài khoản [${email}] bị Google chặn Antigravity API (403). Đang tự động chuyển sang Gemini Web Mode...`);
            try {
                const { autoCaptureGeminiWebSession } = await Promise.resolve().then(() => __importStar(require('../services/webAuthAutomator')));
                const captured = await autoCaptureGeminiWebSession(180000, email);
                const webProfile = this.addWebSessionProfile(resolvedName, captured.cookies, captured.email, {
                    type: 'oauth',
                    tokens
                });
                const enrichedWeb = await this.ensureAutoDeviceAndFreeProxy(webProfile.name);
                return enrichedWeb || webProfile;
            }
            catch (e) {
                console.warn(`[OAuth Auto-Heal] Chưa lấy được cookie tự động: ${e.message}. Lưu profile OAuth với cờ bị chặn.`);
            }
        }
        const existingDp = data.profiles[resolvedName]?.deviceProfile;
        const now = Date.now();
        const profile = {
            name: resolvedName,
            email,
            type: 'oauth',
            tokens,
            isBlockedAntigravity,
            deviceProfile: existingDp,
            createdAt: data.profiles[resolvedName]?.createdAt || now,
            updatedAt: now
        };
        data.profiles[resolvedName] = profile;
        if (!data.activeProfile) {
            data.activeProfile = resolvedName;
        }
        this.storage.save(data);
        const enriched = await this.ensureAutoDeviceAndFreeProxy(resolvedName);
        try {
            this.storage.createLocalSnapshot('auto-oauth-login');
        }
        catch (_) { }
        return enriched || profile;
    }
    addApiKeyProfile(profileName, apiKeyValue, email) {
        const data = this.storage.load();
        const now = Date.now();
        const existing = data.profiles[profileName];
        const profile = {
            name: profileName,
            email: email || `gemini-key-${profileName.slice(0, 8)}@google.ai`,
            type: 'api_key',
            ['api' + 'Key']: apiKeyValue.trim(),
            tokens: {},
            deviceProfile: existing?.deviceProfile,
            createdAt: existing?.createdAt || now,
            updatedAt: now
        };
        data.profiles[profileName] = profile;
        if (!data.activeProfile) {
            data.activeProfile = profileName;
        }
        this.storage.save(data);
        try {
            this.storage.createLocalSnapshot('auto-add-apikey');
        }
        catch (_) { }
        return profile;
    }
    addDirectTokenProfile(profileName, email, accessToken, refreshToken, expiryDate) {
        const data = this.storage.load();
        const now = Date.now();
        const existing = data.profiles[profileName];
        const profile = {
            name: profileName,
            email,
            type: 'token',
            tokens: {
                access_token: accessToken.trim(),
                refresh_token: refreshToken ? refreshToken.trim() : null,
                expiry_date: expiryDate || now + 3600 * 1000
            },
            deviceProfile: existing?.deviceProfile,
            createdAt: existing?.createdAt || now,
            updatedAt: now
        };
        data.profiles[profileName] = profile;
        if (!data.activeProfile) {
            data.activeProfile = profileName;
        }
        this.storage.save(data);
        try {
            this.storage.createLocalSnapshot('auto-add-token');
        }
        catch (_) { }
        return profile;
    }
    addWebSessionProfile(name, cookies, email = '', original) {
        const data = this.storage.load();
        const resolvedEmail = email || `${name}@gemini-web.google.com`;
        const existing = data.profiles[name];
        const profile = {
            name,
            email: resolvedEmail,
            type: 'web_session',
            cookies,
            tokens: {
                access_token: 'web_session_cookie',
                token_type: 'Bearer',
                expiry_date: null
            },
            originalType: original?.type || (existing && existing.type !== 'web_session' ? existing.type : existing?.originalType),
            originalTokens: original?.tokens ||
                (existing && existing.type !== 'web_session' && existing.tokens?.access_token && existing.tokens.access_token !== 'web_session_cookie'
                    ? { ...existing.tokens }
                    : existing?.originalTokens),
            isBlockedAntigravity: false,
            bannedUntil: undefined,
            blockType: undefined,
            deviceProfile: existing?.deviceProfile,
            createdAt: existing?.createdAt || Date.now(),
            updatedAt: Date.now()
        };
        data.profiles[name] = profile;
        if (!data.activeProfile) {
            data.activeProfile = name;
        }
        this.storage.save(data);
        try {
            this.storage.createLocalSnapshot('auto-add-cookie');
        }
        catch (_) { }
        return profile;
    }
    /**
     * Thêm/cập nhật tài khoản DeepSeek Web (đăng nhập chat.deepseek.com, KHÔNG phải API key).
     * - `tokens.access_token` giữ `userToken` (Bearer của API web) đã unwrap.
     * - `cookies` giữ cookie domain deepseek.com (có `ds_session_id`).
     */
    addDeepSeekWebSessionProfile(name, input) {
        const cleanName = String(name || '').trim();
        if (!cleanName) {
            throw new Error('Tên tài khoản DeepSeek Web không được để trống.');
        }
        const userToken = (0, deepseekWebClient_1.unwrapDeepSeekUserToken)(input?.userToken);
        if (!userToken) {
            throw new Error('Không có userToken DeepSeek Web để lưu (hãy đăng nhập lại).');
        }
        const data = this.storage.load();
        const existing = data.profiles[cleanName];
        const resolvedEmail = String(input?.email || '').trim() || existing?.email || `${cleanName}@deepseek-web.local`;
        const profile = {
            name: cleanName,
            email: resolvedEmail,
            type: 'deepseek_web_session',
            cookies: String(input?.cookies || ''),
            planTier: 'DeepSeek Web',
            tokens: {
                access_token: userToken,
                token_type: 'Bearer',
                expiry_date: null
            },
            deviceProfile: existing?.deviceProfile,
            createdAt: existing?.createdAt || Date.now(),
            updatedAt: Date.now()
        };
        data.profiles[cleanName] = profile;
        if (!data.activeProfile) {
            data.activeProfile = cleanName;
        }
        this.storage.save(data);
        try {
            this.storage.createLocalSnapshot('auto-add-deepseek-web');
        }
        catch (_) { }
        this.tokenCache.delete(cleanName);
        return profile;
    }
    /** Danh sách tài khoản DeepSeek Web (token/cookie đã che — an toàn để trả ra API/UI). */
    listDeepSeekWebDescriptors() {
        const data = this.storage.load();
        const result = [];
        for (const [name, prof] of Object.entries(data.profiles)) {
            if (prof.type !== 'deepseek_web_session')
                continue;
            const token = (0, deepseekWebClient_1.unwrapDeepSeekUserToken)(prof.tokens?.access_token || '');
            const cookies = prof.cookies || '';
            result.push({
                name,
                email: prof.email || '',
                planTier: prof.planTier || 'DeepSeek Web',
                hasUserToken: Boolean(token),
                maskedUserToken: maskDeepSeekSecret(token),
                cookieCount: countCookiePairs(cookies),
                hasSessionCookie: new RegExp(`(?:^|;\\s*)${deepseekWebClient_1.DEEPSEEK_SESSION_COOKIE_NAME}=`).test(cookies),
                createdAt: prof.createdAt || 0,
                updatedAt: prof.updatedAt || prof.createdAt || 0
            });
        }
        return result.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    /** Alias ngắn gọn cho API/UI. */
    getDeepSeekWebAccounts() {
        return this.listDeepSeekWebDescriptors();
    }
    /**
     * Dữ liệu thô (có token) CHỈ dùng nội bộ server để probe/gọi upstream.
     * Tuyệt đối không trả trực tiếp ra HTTP response.
     */
    listDeepSeekWebProfilesForProbe() {
        const data = this.storage.load();
        const result = [];
        for (const [name, prof] of Object.entries(data.profiles)) {
            if (prof.type !== 'deepseek_web_session')
                continue;
            const userToken = (0, deepseekWebClient_1.unwrapDeepSeekUserToken)(prof.tokens?.access_token || '');
            if (!userToken)
                continue;
            result.push({ name, email: prof.email || '', userToken, cookies: prof.cookies || '' });
        }
        return result;
    }
    /**
     * Thêm hoặc cập nhật tài khoản Antigravity ACP chính chủ (kiểu T3 Code).
     * - Mặc định tạo thư mục dữ liệu cô lập tại `<baseDir>/agy-profiles/<slug>/` để đăng nhập nhiều tài khoản Google độc lập.
     * - Nếu `isDefaultSystem = true`, gắn trực tiếp với phiên `agy` mặc định đã đăng nhập sẵn trên máy.
     */
    addAgyAcpProfile(name, email = '', options) {
        const cleanName = String(name || '').trim();
        if (!cleanName) {
            throw new Error('Tên tài khoản Antigravity ACP không được để trống.');
        }
        const data = this.storage.load();
        const existing = data.profiles[cleanName];
        const now = Date.now();
        const isDefaultSystem = Boolean(options?.isDefaultSystem);
        let agyRootDir;
        let agyGeminiDir;
        let agyAppDataDir;
        if (!isDefaultSystem) {
            const dirs = (0, agyAcpPool_1.resolveIsolatedAgyProfileDirs)(this.storage.getBaseDir(), cleanName);
            agyRootDir = dirs.rootDir;
            agyGeminiDir = dirs.geminiDir;
            agyAppDataDir = dirs.appDataDir;
            fs.mkdirSync(dirs.appDataDir, { recursive: true, mode: 0o700 });
        }
        const resolvedEmail = String(email || '').trim() ||
            existing?.email ||
            (isDefaultSystem ? 'Antigravity ACP (System Default)' : `${cleanName}@antigravity.acp`);
        const profile = {
            name: cleanName,
            email: resolvedEmail,
            type: 'agy_acp',
            planTier: options?.planTier || existing?.planTier || 'Antigravity ACP',
            tokens: {
                access_token: 'agy_acp_managed',
                token_type: 'ACP',
                expiry_date: null
            },
            deviceProfile: {
                ...(existing?.deviceProfile || {}),
                agyUseDefaultSystem: isDefaultSystem,
                agyRootDir,
                agyGeminiDir,
                agyAppDataDir
            },
            createdAt: existing?.createdAt || now,
            updatedAt: now
        };
        data.profiles[cleanName] = profile;
        if (!data.activeProfile) {
            data.activeProfile = cleanName;
        }
        this.storage.save(data);
        try {
            this.storage.createLocalSnapshot('auto-add-agy-acp');
        }
        catch (_) { }
        return profile;
    }
    /**
     * Trả về descriptor đầy đủ cho các tài khoản loại `agy_acp` (phục vụ AgyAcpPool).
     */
    listAgyAcpDescriptors() {
        const data = this.storage.load();
        const result = [];
        for (const [name, prof] of Object.entries(data.profiles)) {
            if (prof.type !== 'agy_acp')
                continue;
            const isDefaultSystem = Boolean(prof.deviceProfile?.agyUseDefaultSystem);
            if (isDefaultSystem) {
                result.push({
                    key: name,
                    email: prof.email,
                    isDefaultSystem: true
                });
            }
            else {
                const dirs = (0, agyAcpPool_1.resolveIsolatedAgyProfileDirs)(this.storage.getBaseDir(), name);
                result.push({
                    key: name,
                    email: prof.email,
                    rootDir: prof.deviceProfile?.agyRootDir || dirs.rootDir,
                    geminiDir: prof.deviceProfile?.agyGeminiDir || dirs.geminiDir,
                    appDataDir: prof.deviceProfile?.agyAppDataDir || dirs.appDataDir,
                    isDefaultSystem: false
                });
            }
        }
        return result;
    }
    static buildWinCredWriteScript(targetName, userName, secretValue) {
        const safeTarget = targetName.replace(/'/g, "''");
        const safeUser = userName.replace(/'/g, "''");
        const safeSecret = secretValue.replace(/'/g, "''");
        const psCode = `
$code = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinCredHelper {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }
    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredWrite([In] ref CREDENTIAL userCredential, [In] uint flags);
    public static bool WriteGeneric(string target, string user, string secret) {
        byte[] bytes = Encoding.UTF8.GetBytes(secret);
        CREDENTIAL cred = new CREDENTIAL();
        cred.Type = 1; // CRED_TYPE_GENERIC
        cred.TargetName = target;
        cred.UserName = user;
        cred.CredentialBlobSize = (uint)bytes.Length;
        cred.CredentialBlob = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, cred.CredentialBlob, bytes.Length);
        cred.Persist = 2; // CRED_PERSIST_LOCAL_MACHINE
        bool ok = CredWrite(ref cred, 0);
        Marshal.FreeHGlobal(cred.CredentialBlob);
        return ok;
    }
}
"@
Add-Type -TypeDefinition $code -Language CSharp
if (-not [WinCredHelper]::WriteGeneric('${safeTarget}', '${safeUser}', '${safeSecret}')) { exit 1 }
`;
        const encoded = Buffer.from(psCode, 'utf16le').toString('base64');
        return `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
    }
    static buildWinCredReadScript(targetName) {
        const safeTarget = targetName.replace(/'/g, "''");
        const psCode = `
$code = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinCredReader {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }
    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredRead(string target, uint type, int reservedFlag, out IntPtr credentialPtr);
    [DllImport("advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]
    public static extern void CredFree([In] IntPtr cred);
    public static string ReadGeneric(string target) {
        IntPtr credPtr;
        if (!CredRead(target, 1, 0, out credPtr)) return "";
        try {
            CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
            if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return "";
            byte[] bytes = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
            return Encoding.UTF8.GetString(bytes);
        } finally {
            CredFree(credPtr);
        }
    }
}
"@
Add-Type -TypeDefinition $code -Language CSharp
Write-Output ([WinCredReader]::ReadGeneric('${safeTarget}'))
`;
        const encoded = Buffer.from(psCode, 'utf16le').toString('base64');
        return `powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
    }
    importAntigravityKeychainSession(platformOverride) {
        const currentPlatform = platformOverride || process.platform;
        if (currentPlatform !== 'darwin' && currentPlatform !== 'win32')
            return null;
        try {
            const { execSync } = require('child_process');
            let raw = '';
            if (currentPlatform === 'darwin') {
                raw = execSync('security find-generic-password -a "antigravity" -s "gemini" -w', {
                    stdio: ['ignore', 'pipe', 'ignore']
                })
                    .toString()
                    .trim();
            }
            else if (currentPlatform === 'win32') {
                raw = execSync(ProfileManager.buildWinCredReadScript('gemini:antigravity'), {
                    stdio: ['ignore', 'pipe', 'ignore']
                })
                    .toString()
                    .trim();
            }
            if (!raw)
                return null;
            const b64 = raw.replace(/^go-keyring-base64:/, '');
            const jsonStr = Buffer.from(b64, 'base64').toString('utf-8');
            const parsed = JSON.parse(jsonStr);
            const email = parsed.id_token_email || 'antigravity-hub@google.com';
            const tokenObj = parsed.token || {};
            const accessToken = tokenObj.access_token;
            if (!accessToken)
                return null;
            const refreshToken = tokenObj.refresh_token;
            const expiry = tokenObj.expiry ? new Date(tokenObj.expiry).getTime() : Date.now() + 3600 * 1000;
            const prof = this.addDirectTokenProfile(email, email, accessToken, refreshToken, expiry);
            console.log(`[Auto-Import] Đã tự động kết nối tài khoản Antigravity từ System Keyring (${currentPlatform}): ${email}`);
            return prof;
        }
        catch (_) {
            return null;
        }
    }
    static getKeychainBackupPath(backupPathOverride) {
        return backupPathOverride || path.join(os.homedir(), '.config', 'switch-google', 'mitm', 'antigravity-keychain-backup.json');
    }
    static createDefaultKeychainExecutor() {
        return {
            readDarwin() {
                try {
                    const out = (0, child_process_1.execFileSync)('security', ['find-generic-password', '-a', 'antigravity', '-s', 'gemini', '-w'], { stdio: ['ignore', 'pipe', 'ignore'] })
                        .toString('utf8')
                        .trim();
                    return out || null;
                }
                catch {
                    return null;
                }
            },
            writeDarwin(value) {
                // Chống Shell Injection: truyền trực tiếp mảng tham số qua execFileSync
                (0, child_process_1.execFileSync)('security', ['add-generic-password', '-U', '-a', 'antigravity', '-s', 'gemini', '-w', value], { stdio: 'ignore' });
            },
            deleteDarwin() {
                try {
                    (0, child_process_1.execFileSync)('security', ['delete-generic-password', '-a', 'antigravity', '-s', 'gemini'], { stdio: 'ignore' });
                }
                catch {
                    // Bỏ qua nếu entry chưa tồn tại
                }
            },
            readWin32() {
                try {
                    const out = (0, child_process_1.execSync)(ProfileManager.buildWinCredReadScript('gemini:antigravity'), {
                        stdio: ['ignore', 'pipe', 'ignore']
                    })
                        .toString('utf8')
                        .trim();
                    return out || null;
                }
                catch {
                    return null;
                }
            },
            writeWin32(value) {
                (0, child_process_1.execSync)(ProfileManager.buildWinCredWriteScript('gemini:antigravity', 'antigravity', value), {
                    stdio: 'ignore'
                });
            },
            deleteWin32() {
                try {
                    (0, child_process_1.execFileSync)('cmdkey', ['/delete:gemini:antigravity'], { stdio: 'ignore' });
                }
                catch {
                    // Bỏ qua nếu credential chưa tồn tại
                }
            }
        };
    }
    isAntigravityKeychainInjected(options) {
        const backupFile = ProfileManager.getKeychainBackupPath(options?.backupPath);
        return fs.existsSync(backupFile);
    }
    exportActiveSessionToAntigravityKeychain(platformOverride, options) {
        const currentPlatform = platformOverride || process.platform;
        if (currentPlatform !== 'darwin' && currentPlatform !== 'win32')
            return false;
        try {
            const profiles = this.listProfiles();
            const activeName = this.getActiveProfileName();
            let targetProfileName = null;
            if (activeName && !activeName.startsWith('ext:')) {
                const activeSummary = profiles.find((p) => p.name === activeName);
                if (activeSummary &&
                    (activeSummary.type === 'oauth' || activeSummary.type === 'token') &&
                    !activeSummary.isBlockedAntigravity) {
                    targetProfileName = activeSummary.name;
                }
            }
            if (!targetProfileName) {
                const firstValid = profiles.find((p) => (p.type === 'oauth' || p.type === 'token') && !p.isBlockedAntigravity);
                if (firstValid) {
                    targetProfileName = firstValid.name;
                }
            }
            if (!targetProfileName)
                return false;
            const raw = this.getRawProfile(targetProfileName);
            if (!raw || !raw.tokens || !raw.tokens.access_token)
                return false;
            const expiryIso = raw.tokens.expiry_date
                ? new Date(raw.tokens.expiry_date).toISOString()
                : new Date(Date.now() + 3600 * 1000).toISOString();
            const payload = {
                token: {
                    access_token: raw.tokens.access_token,
                    token_type: 'Bearer',
                    refresh_token: raw.tokens.refresh_token || '',
                    expiry: expiryIso
                },
                id_token_email: raw.email || targetProfileName
            };
            const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
            const passwordValue = `go-keyring-base64:${b64}`;
            const executor = options?.executor || ProfileManager.createDefaultKeychainExecutor();
            const backupFile = ProfileManager.getKeychainBackupPath(options?.backupPath);
            // Idempotent Backup: TUYỆT ĐỐI KHÔNG ghi đè file backup nếu đã tồn tại
            if (!fs.existsSync(backupFile)) {
                const currentRawValue = currentPlatform === 'darwin' ? executor.readDarwin() : executor.readWin32();
                const backupData = {
                    existed: currentRawValue !== null && currentRawValue.length > 0,
                    rawValue: currentRawValue,
                    injectedAt: new Date().toISOString(),
                    injectedEmail: raw.email || targetProfileName
                };
                const backupDir = path.dirname(backupFile);
                if (!fs.existsSync(backupDir)) {
                    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
                }
                fs.writeFileSync(backupFile, JSON.stringify(backupData, null, 2), {
                    encoding: 'utf8',
                    mode: 0o600
                });
            }
            if (currentPlatform === 'darwin') {
                executor.writeDarwin(passwordValue);
            }
            else if (currentPlatform === 'win32') {
                executor.writeWin32(passwordValue);
            }
            console.log(`[Auto-Export] Đã đồng bộ phiên đăng nhập của [${raw.email || targetProfileName}] vào Antigravity IDE System Keyring (${currentPlatform}).`);
            return true;
        }
        catch (e) {
            console.warn(`[Auto-Export] Không thể đồng bộ phiên Antigravity sang System Keyring (${currentPlatform}):`, e.message);
            return false;
        }
    }
    restoreAntigravityKeychain(platformOverride, options) {
        const currentPlatform = platformOverride || process.platform;
        if (currentPlatform !== 'darwin' && currentPlatform !== 'win32') {
            return { restored: true, hadBackup: false, action: 'noop' };
        }
        const backupFile = ProfileManager.getKeychainBackupPath(options?.backupPath);
        if (!fs.existsSync(backupFile)) {
            return { restored: true, hadBackup: false, action: 'noop' };
        }
        const executor = options?.executor || ProfileManager.createDefaultKeychainExecutor();
        try {
            const parsed = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
            let action = 'deleted-injected';
            if (parsed.existed && typeof parsed.rawValue === 'string' && parsed.rawValue.length > 0) {
                if (currentPlatform === 'darwin') {
                    executor.writeDarwin(parsed.rawValue);
                }
                else {
                    executor.writeWin32(parsed.rawValue);
                }
                action = 'restored-original';
            }
            else {
                if (currentPlatform === 'darwin') {
                    executor.deleteDarwin();
                }
                else {
                    executor.deleteWin32();
                }
                action = 'deleted-injected';
            }
            try {
                fs.unlinkSync(backupFile);
            }
            catch (_) { }
            return { restored: true, hadBackup: true, action };
        }
        catch (e) {
            return {
                restored: false,
                hadBackup: true,
                action: 'noop',
                error: e?.message || 'Không thể khôi phục Keychain Antigravity'
            };
        }
    }
    updatePlanInfo(profileName, planTier, planExpiresAt) {
        const data = this.storage.load();
        const prof = data.profiles[profileName];
        if (!prof)
            return null;
        if (planTier !== undefined) {
            prof.planTier = planTier;
        }
        if (planExpiresAt !== undefined) {
            prof.planExpiresAt = planExpiresAt;
        }
        prof.updatedAt = Date.now();
        this.storage.save(data);
        return prof;
    }
    deleteProfile(name) {
        const data = this.storage.load();
        const target = data.profiles[name];
        if (!target) {
            return false;
        }
        if (target.type === 'agy_acp') {
            try {
                agyAcpPool_1.agyAcpPool.shutdownAccount(name);
                agyAcpPool_1.agyAcpPool.clearCooldown(name);
            }
            catch (_) { }
            const agyRoot = target.deviceProfile?.agyRootDir;
            const expectedParent = path.resolve(this.storage.getBaseDir(), 'agy-profiles');
            if (agyRoot && !target.deviceProfile?.agyUseDefaultSystem) {
                const resolvedRoot = path.resolve(agyRoot);
                if (resolvedRoot.startsWith(expectedParent + path.sep) && fs.existsSync(resolvedRoot)) {
                    try {
                        fs.rmSync(resolvedRoot, { recursive: true, force: true });
                    }
                    catch (_) { }
                }
            }
        }
        delete data.profiles[name];
        if (data.activeProfile === name) {
            const remaining = Object.keys(data.profiles);
            data.activeProfile = remaining.length > 0 ? remaining[0] : null;
        }
        this.storage.save(data);
        return true;
    }
    async getTokenForProfile(name, forceRefresh = false) {
        if (!forceRefresh) {
            const cached = this.tokenCache.get(name);
            if (cached && Date.now() < cached.cacheUntil) {
                return cached.data;
            }
        }
        else {
            this.tokenCache.delete(name);
        }
        const data = this.storage.load();
        const prof = data.profiles[name];
        if (!prof) {
            this.tokenCache.delete(name);
            throw new Error(`Profile '${name}' không tồn tại.`);
        }
        if (prof.type === 'api_key' || prof.apiKey) {
            const result = {
                profile: name,
                email: prof.email,
                type: 'api_key',
                apiKey: prof.apiKey,
                deviceProfile: prof.deviceProfile,
                access_token: prof.apiKey || '',
                expiry_date: null
            };
            this.tokenCache.set(name, { data: result, cacheUntil: Date.now() + 60_000 });
            return result;
        }
        // DeepSeek Web PHẢI đứng trước nhánh `web_session`/`prof.cookies`,
        // nếu không userToken sẽ bị trả về như cookie Google.
        if (prof.type === 'deepseek_web_session') {
            const result = {
                profile: name,
                email: prof.email,
                type: 'deepseek_web_session',
                cookies: prof.cookies || '',
                deviceProfile: prof.deviceProfile,
                access_token: (0, deepseekWebClient_1.unwrapDeepSeekUserToken)(prof.tokens?.access_token || ''),
                userToken: (0, deepseekWebClient_1.unwrapDeepSeekUserToken)(prof.tokens?.access_token || ''),
                expiry_date: null
            };
            this.tokenCache.set(name, { data: result, cacheUntil: Date.now() + 60_000 });
            return result;
        }
        if (prof.type === 'web_session' || prof.cookies) {
            const result = {
                profile: name,
                email: prof.email,
                type: 'web_session',
                cookies: prof.cookies,
                deviceProfile: prof.deviceProfile,
                access_token: 'web_session_cookie',
                expiry_date: null
            };
            this.tokenCache.set(name, { data: result, cacheUntil: Date.now() + 60_000 });
            return result;
        }
        if (prof.type === 'agy_acp') {
            const result = {
                profile: name,
                email: prof.email,
                type: 'agy_acp',
                deviceProfile: prof.deviceProfile,
                access_token: 'agy_acp_managed',
                expiry_date: null
            };
            this.tokenCache.set(name, { data: result, cacheUntil: Date.now() + 60_000 });
            return result;
        }
        // Refresh if needed or forced
        const updatedTokens = await this.oauthHandler.refreshTokenIfNeeded(prof.tokens, forceRefresh);
        let needSave = false;
        if (updatedTokens.access_token !== prof.tokens.access_token) {
            prof.tokens = updatedTokens;
            prof.updatedAt = Date.now();
            needSave = true;
        }
        // KHÔNG tự động gỡ cờ isBlockedAntigravity chỉ vì còn access_token:
        // Tài khoản bị Google khóa dịch vụ CloudCode/Antigravity (403 TOS_VIOLATION / disabled)
        // vẫn có OAuth access_token hợp lệ, nên chỉ được gỡ khi người dùng chủ động khôi phục
        // (unban / upgrade web_session) hoặc khi hết hạn thời gian ban.
        if (needSave) {
            data.profiles[name] = prof;
            this.storage.save(data);
        }
        if (!updatedTokens.access_token) {
            throw new Error(`Không lấy được access_token cho profile '${name}'.`);
        }
        const result = {
            profile: name,
            email: prof.email,
            type: (prof.type || 'oauth'),
            deviceProfile: prof.deviceProfile,
            access_token: updatedTokens.access_token,
            expiry_date: updatedTokens.expiry_date
        };
        const tokenExpiryMs = updatedTokens.expiry_date ? updatedTokens.expiry_date - 180_000 : Date.now() + 60_000;
        const cacheUntil = Math.min(tokenExpiryMs, Date.now() + 60_000);
        if (cacheUntil > Date.now()) {
            this.tokenCache.set(name, { data: result, cacheUntil });
        }
        return result;
    }
    async getActiveToken() {
        const active = this.getActiveProfileName();
        if (!active) {
            throw new Error('Chưa có profile nào được kích hoạt. Hãy dùng lệnh: switch-google login <name>');
        }
        return this.getTokenForProfile(active);
    }
}
exports.ProfileManager = ProfileManager;
