"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createAdminAuthMiddleware = createAdminAuthMiddleware;
exports.registerHubRoutes = registerHubRoutes;
const hubSecurity_1 = require("../services/hubSecurity");
const clientMode_1 = require("../services/clientMode");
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
 * Middleware khóa bảo mật toàn bộ `/api/*` khi Admin Password được bật.
 * Tự miễn trừ `/api/auth/status`, `/api/auth/login`, `/api/auth/logout`, và `/api/client/*` (dùng Client Key riêng).
 */
function createAdminAuthMiddleware(manager, security = hubSecurity_1.hubSecurity) {
    return (req, res, next) => {
        if (!req.path.startsWith('/api/')) {
            return next();
        }
        if (req.path === '/api/auth/status' ||
            req.path === '/api/auth/login' ||
            req.path === '/api/auth/logout' ||
            req.path.startsWith('/api/client/')) {
            return next();
        }
        const sqlite = manager.getStorage().getSqlite();
        if (!security.isRequestAdminAuthenticated(sqlite, req)) {
            res.status(401).json({
                error: 'Yêu cầu đăng nhập Admin để truy cập API quản trị.',
                code: 'admin_auth_required'
            });
            return;
        }
        next();
    };
}
/**
 * Đăng ký các endpoint:
 * - `/api/auth/*`: Đăng nhập/Đăng xuất/Cài đặt mật khẩu Admin Dashboard
 * - `/api/client/*`: Token Broker API bảo mật bằng Client Key (cho máy Client kéo `access_token`)
 * - `/api/hub/*`: Cấu hình chế độ Máy Chủ / Máy Client (`standalone | server | client`)
 */
function registerHubRoutes(app, manager, rotator, security = hubSecurity_1.hubSecurity) {
    /* ========================================================================
       1. ADMIN AUTHENTICATION (`/api/auth/*`)
       ======================================================================== */
    app.get('/api/auth/status', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const cfg = security.getAdminAuthConfig(sqlite);
        const isLocalhost = hubSecurity_1.HubSecurityManager.isDirectLoopbackRequest(req);
        const authenticated = security.isRequestAdminAuthenticated(sqlite, req);
        res.json({
            enabled: cfg.enabled,
            allowLocalhostBypass: cfg.allowLocalhostBypass,
            authenticated,
            isLocalhost
        });
    });
    app.post('/api/auth/login', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const password = String(req.body?.password || '');
        const clientIp = hubSecurity_1.HubSecurityManager.getClientIp(req);
        const result = security.verifyAdminLogin(sqlite, password, clientIp);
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
            token: result.sessionToken || null
        });
    });
    app.post('/api/auth/logout', (req, res) => {
        const token = security.extractSessionToken(req);
        security.revokeSession(token);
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
                res.json({ success: true, config: cfg, message: 'Đã tắt mật khẩu bảo vệ Admin Dashboard.' });
                return;
            }
            if (password && String(password).trim().length > 0) {
                const cfg = security.setAdminPassword(sqlite, String(password), allowLocalhostBypass);
                // Cấp luôn session mới cho chính phiên Admin vừa đặt mật khẩu để không bị văng ra
                const login = security.verifyAdminLogin(sqlite, String(password), hubSecurity_1.HubSecurityManager.getClientIp(req));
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
       2. TOKEN BROKER API CHO MÁY CLIENT (`/api/client/*`)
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
       3. CẤU HÌNH CHẾ ĐỘ MÁY CHỦ / MÁY CLIENT (`/api/hub/*`)
       ======================================================================== */
    app.get('/api/hub/config', (_req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        res.json({
            ...clientMode_1.ClientModeManager.getMaskedConfig(sqlite),
            adminAuth: security.getAdminAuthConfig(sqlite)
        });
    });
    app.put('/api/hub/config', (req, res) => {
        const sqlite = manager.getStorage().getSqlite();
        const { mode, publicUrl, remoteServerUrl, remoteClientKey, forwardOpenAiToServer } = req.body || {};
        clientMode_1.ClientModeManager.saveConfig(sqlite, {
            mode,
            publicUrl,
            remoteServerUrl,
            remoteClientKey,
            forwardOpenAiToServer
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
