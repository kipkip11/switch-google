"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildServicesCatalog = buildServicesCatalog;
exports.createAdminAuthMiddleware = createAdminAuthMiddleware;
exports.registerHubRoutes = registerHubRoutes;
const hubSecurity_1 = require("../services/hubSecurity");
const clientMode_1 = require("../services/clientMode");
const externalProviders_1 = require("../services/externalProviders");
const costCalculator_1 = require("../services/costCalculator");
const agyCliProvider_1 = require("../services/agyCliProvider");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pkg = require('../../package.json');
function isSecureRequest(req) {
    const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    return Boolean(req.secure || proto === 'https');
}
function buildSessionCookie(token, maxAgeSeconds, secure) {
    const parts = [
        `${hubSecurity_1.ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Lax',
        `Max-Age=${maxAgeSeconds}`
    ];
    if (secure)
        parts.push('Secure');
    return parts.join('; ');
}
function resolveBearerClientKey(manager, req) {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer '))
        return null;
    const raw = auth.slice(7).trim();
    if (!raw)
        return null;
    const keys = manager.getApiKeys();
    return keys.find((k) => k.key === raw) || null;
}
/**
 * Xây dựng danh mục dịch vụ đang có trên máy chủ (kèm trạng thái sẵn sàng và đơn giá VNĐ).
 */
function buildServicesCatalog(manager) {
    const sqlite = manager.getStorage().getSqlite();
    const profiles = manager.listProfiles();
    const pricingCfg = costCalculator_1.CostCalculator.getConfig(sqlite);
    const catalog = [];
    const hasAgy = Boolean((0, agyCliProvider_1.resolveAgyBinaryPath)()) || profiles.some((p) => p.type === 'agy_acp');
    const agyRate = pricingCfg.serviceRates['agy_acp'] || { inputPer1MVnd: 8000, outputPer1MVnd: 24000 };
    catalog.push({
        id: 'agy_acp',
        name: 'Antigravity ACP Chính Chủ (Gemini / Claude)',
        category: 'acp',
        ready: hasAgy,
        isFree: agyRate.inputPer1MVnd === 0 && agyRate.outputPer1MVnd === 0,
        models: agyCliProvider_1.DEFAULT_AGY_MODELS.map((m) => `agy::${m}`),
        inputPer1MVnd: agyRate.inputPer1MVnd,
        outputPer1MVnd: agyRate.outputPer1MVnd
    });
    const hasOfficialKey = profiles.some((p) => p.type === 'api_key');
    const officialRate = pricingCfg.serviceRates['google_official'] || { inputPer1MVnd: 7500, outputPer1MVnd: 25000 };
    catalog.push({
        id: 'google_official',
        name: 'Google Official API Key',
        category: 'google',
        ready: hasOfficialKey,
        isFree: officialRate.inputPer1MVnd === 0 && officialRate.outputPer1MVnd === 0,
        models: ['google_official::gemini-2.5-pro', 'google_official::gemini-2.5-flash', 'google_official::gemini-2.5-flash-lite'],
        inputPer1MVnd: officialRate.inputPer1MVnd,
        outputPer1MVnd: officialRate.outputPer1MVnd
    });
    const hasGoogleCloud = profiles.some((p) => p.type === 'oauth' || p.type === 'token' || p.type === 'web_session');
    const cloudRate = pricingCfg.serviceRates['google_cloudcode'] || { inputPer1MVnd: 9000, outputPer1MVnd: 9000 };
    catalog.push({
        id: 'google_cloudcode',
        name: 'Google CloudCode (OAuth / Token Pool)',
        category: 'google',
        ready: hasGoogleCloud,
        isFree: cloudRate.inputPer1MVnd === 0 && cloudRate.outputPer1MVnd === 0,
        models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3-flash', 'claude-3-7-sonnet'],
        inputPer1MVnd: cloudRate.inputPer1MVnd,
        outputPer1MVnd: cloudRate.outputPer1MVnd
    });
    const extProviders = externalProviders_1.ExternalProviderManager.getProviders(sqlite);
    for (const ep of extProviders) {
        const rate = pricingCfg.serviceRates[ep.id] || {
            inputPer1MVnd: ep.isFree ? 0 : pricingCfg.defaultInputPer1MVnd,
            outputPer1MVnd: ep.isFree ? 0 : pricingCfg.defaultOutputPer1MVnd,
            isFree: ep.isFree
        };
        catalog.push({
            id: ep.id,
            name: ep.name,
            category: 'external',
            ready: Boolean(ep.enabled && (ep.apiKey || ep.baseUrl.includes('localhost'))),
            isFree: Boolean(ep.isFree || (rate.inputPer1MVnd === 0 && rate.outputPer1MVnd === 0)),
            models: (ep.models || []).map((m) => `${ep.id}::${m}`),
            inputPer1MVnd: rate.inputPer1MVnd,
            outputPer1MVnd: rate.outputPer1MVnd
        });
    }
    return catalog;
}
/**
 * Middleware khóa bảo mật toàn bộ `/api/*` khi hệ thống tài khoản / Admin Auth được bật.
 * - Miễn trừ: `/api/auth/*` (public endpoints), `/api/client/*` (Client Key riêng), `/api/portal/*` (Session User/Admin).
 * - Tài khoản `role: 'user'` gọi vào API quản trị (`/api/profiles`, `/api/users`, `/api/system`, ...) bị chặn `403`.
 */
function createAdminAuthMiddleware(manager, security = hubSecurity_1.hubSecurity) {
    return (req, res, next) => {
        if (!req.path.startsWith('/api/')) {
            return next();
        }
        if (req.path === '/api/auth/status' ||
            req.path === '/api/auth/me' ||
            req.path === '/api/auth/setup-admin' ||
            req.path === '/api/auth/registration-policy' ||
            req.path === '/api/auth/register' ||
            req.path === '/api/auth/login' ||
            req.path === '/api/auth/logout' ||
            req.path.startsWith('/api/client/') ||
            req.path.startsWith('/api/portal/')) {
            return next();
        }
        const sqlite = manager.getStorage().getSqlite();
        if (security.isRequestAdminAuthenticated(sqlite, req)) {
            return next();
        }
        const sess = security.getRequestSession(sqlite, req);
        if (sess && sess.role !== 'admin') {
            res.status(403).json({
                error: 'Chỉ tài khoản Admin mới có quyền truy cập khu vực quản trị.',
                code: 'admin_role_required'
            });
            return;
        }
        res.status(401).json({
            error: 'Yêu cầu đăng nhập tài khoản Admin để truy cập API quản trị.',
            code: 'admin_auth_required'
        });
    };
}
function registerHubRoutes(app, manager, rotator, security = hubSecurity_1.hubSecurity) {
    const buildAuthState = (req) => {
        const sqlite = manager.getStorage().getSqlite();
        const cfg = security.getAdminAuthConfig(sqlite);
        const regPolicy = security.getRegistrationPolicy(sqlite);
        const isLocalhost = hubSecurity_1.HubSecurityManager.isDirectLoopbackRequest(req);
        const sess = security.getRequestSession(sqlite, req);
        const adminBypassed = cfg.enabled && cfg.allowLocalhostBypass && isLocalhost && !sess;
        const authenticated = !cfg.enabled || adminBypassed || Boolean(sess);
        const currentUser = sess
            ? { id: sess.userId, username: sess.username, role: sess.role }
            : adminBypassed
                ? { id: 'localhost-admin', username: 'admin (localhost)', role: 'admin' }
                : null;
        return {
            enabled: cfg.enabled,
            hasAdminUser: cfg.hasAdminUser,
            usersCount: cfg.usersCount,
            allowLocalhostBypass: cfg.allowLocalhostBypass,
            allowSelfRegister: regPolicy.allowSelfRegister,
            autoApproveRegister: regPolicy.autoApprove,
            authenticated,
            isLocalhost,
            user: currentUser
        };
    };
    /* ========================================================================
       1. AUTHENTICATION & SELF-REGISTRATION (`/api/auth/*`)
       ======================================================================== */
    app.get('/api/auth/status', (req, res) => {
        res.json(buildAuthState(req));
    });
    app.get('/api/auth/me', (req, res) => {
        res.json(buildAuthState(req));
    });
    app.get('/api/auth/registration-policy', (_req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const policy = security.getRegistrationPolicy(sqlite);
        res.json({
            allowSelfRegister: policy.allowSelfRegister,
            autoApprove: policy.autoApprove
        });
    });
    app.post('/api/auth/setup-admin', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const cfg = security.getAdminAuthConfig(sqlite);
        if (cfg.hasAdminUser) {
            res.status(409).json({ error: 'Hệ thống đã có tài khoản Admin. Vui lòng đăng nhập bằng tài khoản hiện có.' });
            return;
        }
        const username = String(req.body?.username || 'admin').trim();
        const password = String(req.body?.password || '').trim();
        const allowLocalhostBypass = req.body?.allowLocalhostBypass !== undefined ? Boolean(req.body.allowLocalhostBypass) : true;
        try {
            const user = security.createUser(sqlite, {
                username,
                password,
                role: 'admin',
                allowTokenBroker: true
            });
            security.updateAdminPolicy(sqlite, allowLocalhostBypass);
            const login = security.verifyLogin(sqlite, user.username, password, hubSecurity_1.HubSecurityManager.getClientIp(req));
            if (login.sessionToken) {
                res.setHeader('Set-Cookie', buildSessionCookie(login.sessionToken, 7 * 24 * 3600, isSecureRequest(req)));
            }
            res.json({
                success: true,
                user,
                token: login.sessionToken || null,
                message: `Đã khởi tạo tài khoản Admin [${user.username}] thành công!`
            });
        }
        catch (err) {
            res.status(400).json({ error: err?.message || 'Không thể khởi tạo tài khoản Admin.' });
        }
    });
    app.post('/api/auth/register', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const policy = security.getRegistrationPolicy(sqlite);
        if (!policy.allowSelfRegister) {
            res.status(403).json({
                error: 'Admin đang tạm tắt tính năng tự đăng ký tài khoản mới.',
                code: 'registration_disabled'
            });
            return;
        }
        const username = String(req.body?.username || '').trim();
        const displayName = String(req.body?.displayName || username).trim();
        const password = String(req.body?.password || '').trim();
        try {
            const createdKey = manager.createApiKey(`User:${username.toLowerCase()}`);
            security.setKeyScope(sqlite, createdKey.id, {
                allowTokenBroker: policy.defaultAllowTokenBroker
            });
            const user = security.createUser(sqlite, {
                username,
                displayName,
                password,
                role: 'user',
                enabled: policy.autoApprove,
                allowTokenBroker: policy.defaultAllowTokenBroker,
                linkedKeyId: createdKey.id,
                allowedServices: policy.defaultAllowedServices,
                allowedCombos: policy.defaultAllowedCombos,
                budgetLimitVnd: policy.defaultBudgetLimitVnd
            });
            if (!policy.autoApprove) {
                res.json({
                    success: true,
                    pendingApproval: true,
                    user,
                    message: `Đã đăng ký tài khoản [${user.username}]. Vui lòng chờ Admin duyệt kích hoạt trước khi đăng nhập.`
                });
                return;
            }
            const login = security.verifyLogin(sqlite, user.username, password, hubSecurity_1.HubSecurityManager.getClientIp(req));
            if (login.sessionToken) {
                res.setHeader('Set-Cookie', buildSessionCookie(login.sessionToken, 7 * 24 * 3600, isSecureRequest(req)));
            }
            res.json({
                success: true,
                pendingApproval: false,
                user,
                token: login.sessionToken || null,
                createdKey: { id: createdKey.id, name: createdKey.name, key: createdKey.key },
                message: `Đăng ký tài khoản [${user.username}] thành công! Profile riêng của bạn đã sẵn sàng.`
            });
        }
        catch (err) {
            res.status(400).json({ error: err?.message || 'Không thể đăng ký tài khoản mới.' });
        }
    });
    app.post('/api/auth/login', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const username = String(req.body?.username || '').trim();
        const password = String(req.body?.password || '');
        const clientIp = hubSecurity_1.HubSecurityManager.getClientIp(req);
        const result = security.verifyLogin(sqlite, username, password, clientIp);
        if (!result.ok) {
            res.status(result.retryAfterSeconds ? 429 : 401).json({
                error: result.error || 'Đăng nhập thất bại.',
                retryAfterSeconds: result.retryAfterSeconds
            });
            return;
        }
        if (result.sessionToken) {
            res.setHeader('Set-Cookie', buildSessionCookie(result.sessionToken, 7 * 24 * 3600, isSecureRequest(req)));
        }
        res.json({
            success: true,
            token: result.sessionToken || null,
            user: result.user || null
        });
    });
    app.post('/api/auth/logout', (req, res) => {
        const token = security.extractSessionToken(req);
        security.revokeSession(token, manager.getStorage().getSqlite());
        res.setHeader('Set-Cookie', buildSessionCookie('', 0, isSecureRequest(req)));
        res.json({ success: true });
    });
    app.post('/api/auth/password', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const { enabled, password, allowLocalhostBypass } = req.body || {};
        try {
            if (enabled === false) {
                const cfg = security.disableAdminPassword(sqlite);
                res.setHeader('Set-Cookie', buildSessionCookie('', 0, isSecureRequest(req)));
                res.json({ success: true, config: cfg, message: 'Đã tắt khóa bảo vệ đăng nhập Dashboard.' });
                return;
            }
            if (password && String(password).trim().length > 0) {
                const cfg = security.setAdminPassword(sqlite, String(password), allowLocalhostBypass);
                const login = security.verifyLogin(sqlite, '', String(password), hubSecurity_1.HubSecurityManager.getClientIp(req));
                if (login.sessionToken) {
                    res.setHeader('Set-Cookie', buildSessionCookie(login.sessionToken, 7 * 24 * 3600, isSecureRequest(req)));
                }
                res.json({
                    success: true,
                    config: cfg,
                    message: 'Đã cập nhật mật khẩu Admin Dashboard thành công!'
                });
                return;
            }
            if (allowLocalhostBypass !== undefined) {
                const cfg = security.updateAdminPolicy(sqlite, Boolean(allowLocalhostBypass));
                res.json({ success: true, config: cfg, message: 'Đã cập nhật chính sách truy cập Localhost.' });
                return;
            }
            res.status(400).json({ error: 'Vui lòng nhập mật khẩu mới (ít nhất 4 ký tự).' });
        }
        catch (err) {
            res.status(400).json({ error: err?.message || 'Không thể cập nhật mật khẩu Admin.' });
        }
    });
    /* ========================================================================
       2. QUẢN LÝ TÀI KHOẢN ĐĂNG NHẬP & PHÂN QUYỀN DỊCH VỤ (`/api/users`, CHỈ ADMIN)
       ======================================================================== */
    app.get('/api/users', (_req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const allKeys = new Map(manager.getApiKeys().map((k) => [k.id, k]));
        const users = security.listUsersSafe(sqlite).map((u) => {
            const linked = u.linkedKeyId ? allKeys.get(u.linkedKeyId) : undefined;
            const billing = security.getUserBillingSummary(sqlite, u.id);
            return {
                ...u,
                linkedKeyName: linked?.name || null,
                linkedKeyPreview: linked?.key
                    ? `${linked.key.slice(0, 12)}••••${linked.key.slice(-4)}`
                    : null,
                billing
            };
        });
        res.json({ users });
    });
    app.post('/api/users', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const { username, displayName, password, role, allowTokenBroker, autoCreateKey, allowedServices, allowedCombos, budgetLimitVnd } = req.body || {};
        try {
            const userRole = role === 'admin' ? 'admin' : 'user';
            let linkedKeyId = null;
            let createdKey = null;
            const shouldCreateKey = autoCreateKey !== undefined ? Boolean(autoCreateKey) : userRole === 'user';
            if (shouldCreateKey) {
                createdKey = manager.createApiKey(`User:${String(username || '').trim().toLowerCase()}`);
                linkedKeyId = createdKey.id;
                security.setKeyScope(sqlite, createdKey.id, {
                    allowTokenBroker: Boolean(allowTokenBroker)
                });
            }
            const user = security.createUser(sqlite, {
                username,
                displayName,
                password,
                role: userRole,
                allowTokenBroker: Boolean(allowTokenBroker),
                linkedKeyId,
                allowedServices,
                allowedCombos,
                budgetLimitVnd
            });
            res.json({
                success: true,
                user,
                createdKey: createdKey ? { id: createdKey.id, name: createdKey.name, key: createdKey.key } : null
            });
        }
        catch (err) {
            res.status(400).json({ error: err?.message || 'Không thể tạo tài khoản.' });
        }
    });
    app.put('/api/users/:id', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const { displayName, password, role, enabled, allowTokenBroker, allowedServices, allowedCombos, budgetLimitVnd } = req.body || {};
        try {
            const updated = security.updateUser(sqlite, req.params.id, {
                displayName,
                password,
                role,
                enabled,
                allowTokenBroker,
                allowedServices,
                allowedCombos,
                budgetLimitVnd
            });
            if (!updated) {
                res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
                return;
            }
            if (updated.linkedKeyId && allowTokenBroker !== undefined) {
                security.setKeyScope(sqlite, updated.linkedKeyId, {
                    allowTokenBroker: Boolean(allowTokenBroker)
                });
            }
            res.json({ success: true, user: updated });
        }
        catch (err) {
            res.status(400).json({ error: err?.message || 'Không thể cập nhật tài khoản.' });
        }
    });
    app.delete('/api/users/:id', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        try {
            const existing = security.getUserById(sqlite, req.params.id);
            if (!existing) {
                res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
                return;
            }
            security.deleteUser(sqlite, req.params.id);
            if (existing.linkedKeyId) {
                manager.deleteApiKey(existing.linkedKeyId);
                security.deleteKeyScope(sqlite, existing.linkedKeyId);
            }
            res.json({ success: true });
        }
        catch (err) {
            res.status(400).json({ error: err?.message || 'Không thể xóa tài khoản.' });
        }
    });
    /* ========================================================================
       3. USER PROFILE WORKSPACE (`/api/portal/*`)
       - Mỗi User đăng nhập có không gian Profile riêng:
         xem & chọn dịch vụ được Admin cấp, theo dõi máy đang dùng và chi phí VNĐ/USD
       ======================================================================== */
    const buildPortalData = (req, user) => {
        const sqlite = manager.getStorage().getSqlite();
        const safeUser = hubSecurity_1.HubSecurityManager.toSafeUser(user);
        const hubCfg = clientMode_1.ClientModeManager.getConfig(sqlite);
        const originFallback = `${isSecureRequest(req) ? 'https' : 'http'}://${req.headers.host || 'localhost:1909'}`;
        const baseUrl = hubCfg.publicUrl || originFallback;
        const linkedKey = user.linkedKeyId
            ? manager.getApiKeys().find((k) => k.id === user.linkedKeyId) || null
            : null;
        const fullCatalog = buildServicesCatalog(manager);
        const availableServices = fullCatalog
            .filter((svc) => hubSecurity_1.HubSecurityManager.isServiceAllowedForUser(user, svc.id))
            .map((svc) => ({
            ...svc,
            selected: safeUser.selectedServices.includes('*') || safeUser.selectedServices.includes(svc.id)
        }));
        const availableCombos = manager
            .getCombos()
            .filter((c) => hubSecurity_1.HubSecurityManager.isComboAllowedForUser(user, c))
            .map((c) => ({
            id: c.id,
            name: c.name,
            strategy: c.strategy,
            models: (c.models || []).filter((m) => hubSecurity_1.HubSecurityManager.isModelAllowedForUser(user, m))
        }));
        const machines = security.getMachineTelemetry(sqlite, user.id);
        const billing = security.getUserBillingSummary(sqlite, user.id);
        const budgetPercent = safeUser.budgetLimitVnd > 0
            ? Math.min(100, Math.round((billing.costVnd / safeUser.budgetLimitVnd) * 100))
            : 0;
        return {
            user: safeUser,
            apiKey: linkedKey?.key || null,
            openAiUrl: `${baseUrl}/v1`,
            tokenBrokerUrl: `${baseUrl}/api/client/token`,
            allowTokenBroker: user.allowTokenBroker,
            availableServices,
            availableCombos,
            machines,
            billing: {
                ...billing,
                budgetLimitVnd: safeUser.budgetLimitVnd,
                budgetPercent
            }
        };
    };
    app.get('/api/portal/me', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const sess = security.getRequestSession(sqlite, req);
        if (!sess) {
            res.status(401).json({ error: 'Vui lòng đăng nhập tài khoản.', code: 'login_required' });
            return;
        }
        const user = security.getUserById(sqlite, sess.userId);
        if (!user) {
            res.status(401).json({ error: 'Tài khoản không tồn tại.' });
            return;
        }
        res.json(buildPortalData(req, user));
    });
    app.put('/api/portal/preferences', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const sess = security.getRequestSession(sqlite, req);
        if (!sess) {
            res.status(401).json({ error: 'Vui lòng đăng nhập tài khoản.', code: 'login_required' });
            return;
        }
        const user = security.getUserById(sqlite, sess.userId);
        if (!user || !user.enabled) {
            res.status(403).json({ error: 'Tài khoản đã bị khóa.' });
            return;
        }
        const { displayName, selectedServices, preferredModel } = req.body || {};
        if (preferredModel && typeof preferredModel === 'string' && preferredModel.trim()) {
            const target = preferredModel.trim();
            const comboMatch = manager.getCombos().find((c) => c.name === target || c.id === target);
            if (comboMatch) {
                if (!hubSecurity_1.HubSecurityManager.isComboAllowedForUser(user, comboMatch)) {
                    res.status(403).json({ error: 'Combo này không nằm trong danh sách được Admin cấp phép.' });
                    return;
                }
            }
            else if (!hubSecurity_1.HubSecurityManager.isModelAllowedForUser(user, target)) {
                res.status(403).json({ error: 'Model này thuộc dịch vụ chưa được Admin cấp phép.' });
                return;
            }
        }
        security.updateUser(sqlite, user.id, {
            displayName,
            selectedServices,
            preferredModel
        });
        const refreshed = security.getUserById(sqlite, user.id);
        res.json({
            success: true,
            ...buildPortalData(req, refreshed),
            message: 'Đã lưu lựa chọn dịch vụ cho Profile của bạn!'
        });
    });
    app.post('/api/portal/pull-token', async (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const sess = security.getRequestSession(sqlite, req);
        if (!sess) {
            res.status(401).json({ error: 'Vui lòng đăng nhập tài khoản.', code: 'login_required' });
            return;
        }
        const user = security.getUserById(sqlite, sess.userId);
        if (!user || !user.enabled) {
            res.status(403).json({ error: 'Tài khoản đã bị khóa.' });
            return;
        }
        if (!user.allowTokenBroker && user.role !== 'admin') {
            res.status(403).json({ error: 'Tài khoản này chưa được Admin cấp quyền lấy Token.' });
            return;
        }
        try {
            const nextAcc = await rotator.getNextAccount([], { allowedTypes: ['oauth', 'token', 'api_key'] });
            const now = Date.now();
            const expiresInSeconds = typeof nextAcc.expiry_date === 'number' && nextAcc.expiry_date > 0
                ? Math.max(0, Math.floor((nextAcc.expiry_date - now) / 1000))
                : null;
            if (user.linkedKeyId) {
                const mach = hubSecurity_1.HubSecurityManager.extractMachineIdentity(req, user.linkedKeyId);
                security.recordClientActivity(user.linkedKeyId, `User:${user.username}`, mach.ip, '/api/portal/pull-token', {
                    sqlite,
                    machineKey: mach.machineKey,
                    machineName: mach.machineName,
                    platform: mach.platform,
                    userAgent: mach.userAgent,
                    userId: user.id,
                    username: user.username
                });
            }
            res.json({
                success: true,
                token: {
                    profile: nextAcc.profile,
                    email: nextAcc.email,
                    type: nextAcc.type || 'oauth',
                    access_token: nextAcc.access_token || '',
                    apiKey: nextAcc.apiKey || undefined,
                    expiry_date: nextAcc.expiry_date ?? null,
                    expiresInSeconds,
                    fetchedAt: now
                }
            });
        }
        catch (err) {
            res.status(err?.status || 503).json({ error: err?.message || 'Không có token khả dụng trên máy chủ.' });
        }
    });
    /* ========================================================================
       4. TOKEN BROKER API CHO MÁY CLIENT (`/api/client/*`)
       ======================================================================== */
    app.get('/api/client/ping', (req, res) => {
        const keyRecord = resolveBearerClientKey(manager, req);
        if (!keyRecord) {
            res.status(401).json({
                error: 'Client Key không hợp lệ hoặc bị thiếu (Authorization: Bearer sk-switch-...).',
                code: 'invalid_client_key'
            });
            return;
        }
        const sqlite = manager.getStorage().getSqlite();
        const mach = hubSecurity_1.HubSecurityManager.extractMachineIdentity(req, keyRecord.id);
        security.recordClientActivity(keyRecord.id, keyRecord.name, mach.ip, '/api/client/ping', {
            sqlite,
            machineKey: mach.machineKey,
            machineName: mach.machineName,
            platform: mach.platform,
            userAgent: mach.userAgent
        });
        const scope = security.getKeyScope(sqlite, keyRecord.id);
        const hubCfg = clientMode_1.ClientModeManager.getConfig(sqlite);
        const profiles = manager.listProfiles();
        const activeCombos = manager.getCombos();
        res.json({
            ok: true,
            serverVersion: pkg.version,
            mode: hubCfg.mode,
            keyId: keyRecord.id,
            keyName: keyRecord.name,
            machineName: mach.machineName,
            scopes: {
                openAiGateway: true,
                tokenBroker: scope.allowTokenBroker
            },
            totalProfiles: profiles.length,
            combosCount: activeCombos.length,
            timestamp: Date.now()
        });
    });
    app.get('/api/client/profiles', (req, res) => {
        const keyRecord = resolveBearerClientKey(manager, req);
        if (!keyRecord) {
            res.status(401).json({ error: 'Client Key không hợp lệ.', code: 'invalid_client_key' });
            return;
        }
        const sqlite = manager.getStorage().getSqlite();
        const scope = security.getKeyScope(sqlite, keyRecord.id);
        if (!scope.allowTokenBroker) {
            res.status(403).json({
                error: 'Client Key này chưa được cấp quyền Token Broker. Vui lòng bật quyền này trong tab API Keys trên Máy Chủ.',
                code: 'token_broker_forbidden'
            });
            return;
        }
        const mach = hubSecurity_1.HubSecurityManager.extractMachineIdentity(req, keyRecord.id);
        security.recordClientActivity(keyRecord.id, keyRecord.name, mach.ip, '/api/client/profiles', {
            sqlite,
            machineKey: mach.machineKey,
            machineName: mach.machineName,
            platform: mach.platform,
            userAgent: mach.userAgent
        });
        const profiles = manager.listProfiles().map((p) => ({
            name: p.name,
            email: p.email,
            type: p.type,
            planTier: p.planTier || null,
            isActive: p.isActive,
            isExpired: p.isExpired
        }));
        res.json({ profiles });
    });
    app.get('/api/client/token', async (req, res) => {
        const keyRecord = resolveBearerClientKey(manager, req);
        if (!keyRecord) {
            res.status(401).json({ error: 'Client Key không hợp lệ.', code: 'invalid_client_key' });
            return;
        }
        const sqlite = manager.getStorage().getSqlite();
        const scope = security.getKeyScope(sqlite, keyRecord.id);
        if (!scope.allowTokenBroker) {
            res.status(403).json({
                error: 'Client Key này chưa được cấp quyền Token Broker. Vui lòng bật quyền "Lấy Token" cho key trong tab API Keys trên Máy Chủ.',
                code: 'token_broker_forbidden'
            });
            return;
        }
        const mach = hubSecurity_1.HubSecurityManager.extractMachineIdentity(req, keyRecord.id);
        security.recordClientActivity(keyRecord.id, keyRecord.name, mach.ip, '/api/client/token', {
            sqlite,
            machineKey: mach.machineKey,
            machineName: mach.machineName,
            platform: mach.platform,
            userAgent: mach.userAgent
        });
        const requestedProfile = typeof req.query.profile === 'string' ? req.query.profile.trim() : '';
        const requestedType = typeof req.query.type === 'string' ? req.query.type.trim() : '';
        try {
            let creds;
            if (requestedProfile) {
                const tokenData = await manager.getTokenForProfile(requestedProfile);
                creds = {
                    profile: tokenData.profile,
                    email: tokenData.email,
                    type: tokenData.type,
                    apiKey: tokenData.apiKey,
                    access_token: tokenData.access_token,
                    expiry_date: tokenData.expiry_date
                };
            }
            else {
                const allowedTypes = requestedType
                    ? requestedType.split(',').map((t) => t.trim()).filter(Boolean)
                    : ['oauth', 'token', 'api_key'];
                const nextAcc = await rotator.getNextAccount([], { allowedTypes });
                creds = {
                    profile: nextAcc.profile,
                    email: nextAcc.email,
                    type: nextAcc.type,
                    apiKey: nextAcc.apiKey,
                    access_token: nextAcc.access_token,
                    expiry_date: nextAcc.expiry_date
                };
            }
            const now = Date.now();
            const expiresInSeconds = typeof creds.expiry_date === 'number' && creds.expiry_date > 0
                ? Math.max(0, Math.floor((creds.expiry_date - now) / 1000))
                : null;
            // Bảo mật tuyệt đối: KHÔNG BAO GIỜ trả `refresh_token` hoặc `cookies` ra máy Client
            res.json({
                profile: creds.profile,
                email: creds.email,
                type: creds.type || 'oauth',
                access_token: creds.access_token || '',
                apiKey: creds.apiKey || undefined,
                expiry_date: creds.expiry_date ?? null,
                expiresInSeconds,
                fetchedAt: now
            });
        }
        catch (err) {
            res.status(err?.status || 503).json({
                error: err?.message || 'Không có tài khoản/token khả dụng trên máy chủ.'
            });
        }
    });
    app.post('/api/client/report', (req, res) => {
        const keyRecord = resolveBearerClientKey(manager, req);
        if (!keyRecord) {
            res.status(401).json({ error: 'Client Key không hợp lệ.', code: 'invalid_client_key' });
            return;
        }
        const sqlite = manager.getStorage().getSqlite();
        const scope = security.getKeyScope(sqlite, keyRecord.id);
        if (!scope.allowTokenBroker) {
            res.status(403).json({ error: 'Client Key chưa được cấp quyền Token Broker.', code: 'token_broker_forbidden' });
            return;
        }
        const { profile, status, durationSeconds } = req.body || {};
        if (!profile || typeof profile !== 'string') {
            res.status(400).json({ error: 'Thiếu trường "profile".' });
            return;
        }
        const mach = hubSecurity_1.HubSecurityManager.extractMachineIdentity(req, keyRecord.id);
        security.recordClientActivity(keyRecord.id, keyRecord.name, mach.ip, '/api/client/report', {
            sqlite,
            machineKey: mach.machineKey,
            machineName: mach.machineName,
            platform: mach.platform,
            userAgent: mach.userAgent
        });
        const numStatus = Number(status || 200);
        if (numStatus === 429) {
            rotator.markCooldown(profile, Math.max(30, Number(durationSeconds || 120)));
        }
        else if (numStatus >= 200 && numStatus < 300) {
            rotator.recordSuccess(profile, 0);
        }
        res.json({ success: true, profile, status: numStatus });
    });
    /* ========================================================================
       5. CẤU HÌNH HUB, GIÁM SÁT MÁY, BẢNG GIÁ & CHÍNH SÁCH ĐĂNG KÝ (`/api/hub/*`)
       ======================================================================== */
    app.get('/api/hub/config', (_req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        res.json({
            ...clientMode_1.ClientModeManager.getMaskedConfig(sqlite),
            adminAuth: security.getAdminAuthConfig(sqlite),
            registrationPolicy: security.getRegistrationPolicy(sqlite),
            activeClients: security.getClientTelemetry(),
            machines: security.getMachineTelemetry(sqlite)
        });
    });
    app.get('/api/hub/clients', (_req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        res.json({
            clients: security.getClientTelemetry(),
            machines: security.getMachineTelemetry(sqlite)
        });
    });
    app.get('/api/hub/machines', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const userId = typeof req.query.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : undefined;
        const machines = security.getMachineTelemetry(sqlite, userId);
        const totalCostVnd = Math.round(machines.reduce((acc, m) => acc + (m.costVnd || 0), 0) * 100) / 100;
        const totalTokens = machines.reduce((acc, m) => acc + (m.totalTokens || 0), 0);
        const onlineCount = machines.filter((m) => m.status === 'online').length;
        res.json({
            machines,
            summary: {
                totalMachines: machines.length,
                onlineCount,
                totalTokens,
                totalCostVnd
            }
        });
    });
    app.get('/api/hub/services-catalog', (_req, res) => {
        res.json({
            services: buildServicesCatalog(manager),
            combos: manager.getCombos().map((c) => ({ id: c.id, name: c.name, strategy: c.strategy, models: c.models }))
        });
    });
    app.get('/api/hub/registration-policy', (_req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        res.json({ policy: security.getRegistrationPolicy(sqlite) });
    });
    app.put('/api/hub/registration-policy', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const policy = security.saveRegistrationPolicy(sqlite, req.body || {});
        res.json({ success: true, policy });
    });
    app.get('/api/hub/pricing', (_req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        res.json({ pricing: costCalculator_1.CostCalculator.getConfig(sqlite) });
    });
    app.put('/api/hub/pricing', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const pricing = costCalculator_1.CostCalculator.saveConfig(sqlite, req.body || {});
        res.json({ success: true, pricing });
    });
    app.put('/api/hub/config', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const { mode, publicUrl, remoteServerUrl, remoteClientKey, forwardOpenAiToServer, autoSyncToken, syncIntervalMinutes } = req.body || {};
        clientMode_1.ClientModeManager.saveConfig(sqlite, {
            mode,
            publicUrl,
            remoteServerUrl,
            remoteClientKey,
            forwardOpenAiToServer,
            autoSyncToken,
            syncIntervalMinutes
        });
        res.json({
            success: true,
            config: clientMode_1.ClientModeManager.getMaskedConfig(sqlite)
        });
    });
    app.post('/api/hub/test-connection', async (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const saved = clientMode_1.ClientModeManager.getConfig(sqlite);
        const serverUrl = req.body?.remoteServerUrl || saved.remoteServerUrl;
        const rawKey = req.body?.remoteClientKey;
        const clientKey = rawKey && !String(rawKey).includes('••••') ? String(rawKey).trim() : saved.remoteClientKey;
        const result = await clientMode_1.ClientModeManager.testRemoteConnection(serverUrl, clientKey);
        res.status(result.ok ? 200 : 502).json(result);
    });
    app.post('/api/hub/pull-token', async (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const saved = clientMode_1.ClientModeManager.getConfig(sqlite);
        const serverUrl = req.body?.remoteServerUrl || saved.remoteServerUrl;
        const rawKey = req.body?.remoteClientKey;
        const clientKey = rawKey && !String(rawKey).includes('••••') ? String(rawKey).trim() : saved.remoteClientKey;
        const result = await clientMode_1.ClientModeManager.pullRemoteToken(serverUrl, clientKey, {
            profile: req.body?.profile,
            type: req.body?.type
        });
        if (!result.ok || !result.token) {
            res.status(result.status || 502).json({
                success: false,
                error: result.error || 'Không lấy được token từ máy chủ.'
            });
            return;
        }
        clientMode_1.ClientModeManager.saveConfig(sqlite, {
            lastPulledAt: Date.now(),
            lastPulledProfile: result.token.profile
        });
        res.json({
            success: true,
            token: result.token
        });
    });
}
