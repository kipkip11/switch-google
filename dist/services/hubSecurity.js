"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.hubSecurity = exports.HubSecurityManager = exports.ADMIN_COOKIE_NAME = void 0;
const crypto_1 = __importDefault(require("crypto"));
const SETTING_ADMIN_HASH = 'hub_admin_password_hash';
const SETTING_ADMIN_LOCAL_BYPASS = 'hub_admin_local_bypass';
const SETTING_KEY_SCOPES = 'hub_virtual_key_scopes';
const SETTING_HUB_USERS = 'hub_users_accounts';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_LOGIN_ATTEMPTS = 10;
exports.ADMIN_COOKIE_NAME = 'sg_admin_session';
class HubSecurityManager {
    sessions = new Map();
    loginAttempts = new Map();
    clientTelemetry = new Map();
    /**
     * Kiểm tra request có thực sự xuất phát từ máy local (loopback) hay không.
     * Nếu đi qua reverse proxy / Cloudflare Tunnel (`CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`),
     * luôn coi là truy cập từ bên ngoài (không phải loopback).
     */
    static isDirectLoopbackRequest(req) {
        if (req.headers['cf-connecting-ip'] ||
            req.headers['x-forwarded-for'] ||
            req.headers['x-real-ip'] ||
            req.headers['forwarded']) {
            return false;
        }
        const remote = String(req.socket?.remoteAddress || req.ip || '').trim();
        return (remote === '127.0.0.1' ||
            remote === '::1' ||
            remote === '::ffff:127.0.0.1' ||
            remote === 'localhost');
    }
    static getClientIp(req) {
        const cfIp = req.headers['cf-connecting-ip'];
        if (typeof cfIp === 'string' && cfIp.trim())
            return cfIp.trim();
        const xff = req.headers['x-forwarded-for'];
        if (typeof xff === 'string' && xff.trim())
            return xff.split(',')[0].trim();
        return String(req.socket?.remoteAddress || req.ip || 'unknown');
    }
    static hashPassword(password) {
        const salt = crypto_1.default.randomBytes(16).toString('hex');
        const derived = crypto_1.default.scryptSync(password, salt, 64).toString('hex');
        return `scrypt:${salt}:${derived}`;
    }
    static verifyPasswordHash(password, storedHash) {
        if (!storedHash || !storedHash.startsWith('scrypt:'))
            return false;
        const parts = storedHash.split(':');
        if (parts.length !== 3)
            return false;
        const [, salt, expectedHex] = parts;
        try {
            const actualBuf = crypto_1.default.scryptSync(password, salt, 64);
            const expectedBuf = Buffer.from(expectedHex, 'hex');
            if (actualBuf.length !== expectedBuf.length)
                return false;
            return crypto_1.default.timingSafeEqual(actualBuf, expectedBuf);
        }
        catch {
            return false;
        }
    }
    /* ======================================================================
       QUẢN LÝ TÀI KHOẢN ĐĂNG NHẬP (MULTI-USER: ADMIN & CLIENT USER)
       ====================================================================== */
    getUsers(sqlite) {
        try {
            const raw = sqlite.getSetting(SETTING_HUB_USERS);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed))
                    return parsed;
            }
        }
        catch {
            // ignore corrupted json
        }
        // Tương thích ngược: nếu trước đó chỉ đặt mật khẩu admin đơn lẻ, tự ánh xạ thành user 'admin'
        const legacyHash = sqlite.getSetting(SETTING_ADMIN_HASH);
        if (legacyHash && legacyHash.trim().length > 0) {
            const migrated = [
                {
                    id: 'usr_admin_legacy',
                    username: 'admin',
                    passwordHash: legacyHash.trim(),
                    role: 'admin',
                    enabled: true,
                    allowTokenBroker: true,
                    linkedKeyId: null,
                    createdAt: Date.now()
                }
            ];
            sqlite.setSetting(SETTING_HUB_USERS, JSON.stringify(migrated));
            return migrated;
        }
        return [];
    }
    saveUsers(sqlite, users) {
        sqlite.setSetting(SETTING_HUB_USERS, JSON.stringify(users));
        const hasAdmin = users.some((u) => u.role === 'admin' && u.enabled);
        if (!hasAdmin) {
            sqlite.setSetting(SETTING_ADMIN_HASH, '');
        }
    }
    static toSafeUser(u) {
        return {
            id: u.id,
            username: u.username,
            role: u.role,
            enabled: u.enabled,
            allowTokenBroker: u.allowTokenBroker,
            linkedKeyId: u.linkedKeyId || null,
            createdAt: u.createdAt,
            lastLoginAt: u.lastLoginAt
        };
    }
    listUsersSafe(sqlite) {
        return this.getUsers(sqlite).map(HubSecurityManager.toSafeUser);
    }
    getUserById(sqlite, userId) {
        return this.getUsers(sqlite).find((u) => u.id === userId) || null;
    }
    createUser(sqlite, params) {
        const cleanUser = String(params.username || '').trim().toLowerCase();
        if (!/^[a-z0-9._-]{3,32}$/.test(cleanUser)) {
            throw new Error('Tên đăng nhập phải dài 3–32 ký tự và chỉ gồm chữ thường, số, dấu chấm, gạch dưới hoặc gạch ngang.');
        }
        const cleanPw = String(params.password || '').trim();
        if (cleanPw.length < 4) {
            throw new Error('Mật khẩu phải có ít nhất 4 ký tự.');
        }
        const users = this.getUsers(sqlite);
        if (users.some((u) => u.username.toLowerCase() === cleanUser)) {
            throw new Error(`Tài khoản "${cleanUser}" đã tồn tại.`);
        }
        const role = params.role === 'admin' ? 'admin' : 'user';
        const user = {
            id: `usr_${Date.now().toString(36)}_${crypto_1.default.randomBytes(3).toString('hex')}`,
            username: cleanUser,
            passwordHash: HubSecurityManager.hashPassword(cleanPw),
            role,
            enabled: true,
            allowTokenBroker: Boolean(params.allowTokenBroker ?? (role === 'admin')),
            linkedKeyId: params.linkedKeyId || null,
            createdAt: Date.now()
        };
        users.push(user);
        this.saveUsers(sqlite, users);
        return HubSecurityManager.toSafeUser(user);
    }
    updateUser(sqlite, userId, patch) {
        const users = this.getUsers(sqlite);
        const idx = users.findIndex((u) => u.id === userId);
        if (idx === -1)
            return null;
        const target = { ...users[idx] };
        if (patch.password !== undefined && String(patch.password).trim().length > 0) {
            const pw = String(patch.password).trim();
            if (pw.length < 4)
                throw new Error('Mật khẩu phải có ít nhất 4 ký tự.');
            target.passwordHash = HubSecurityManager.hashPassword(pw);
            this.revokeSessionsForUser(userId);
        }
        if (patch.role === 'admin' || patch.role === 'user') {
            if (target.role === 'admin' && patch.role !== 'admin') {
                const otherAdmins = users.filter((u) => u.id !== userId && u.role === 'admin' && u.enabled);
                if (otherAdmins.length === 0) {
                    throw new Error('Phải giữ lại ít nhất 1 tài khoản Admin đang hoạt động.');
                }
            }
            target.role = patch.role;
        }
        if (patch.enabled !== undefined) {
            if (target.role === 'admin' && !patch.enabled) {
                const otherAdmins = users.filter((u) => u.id !== userId && u.role === 'admin' && u.enabled);
                if (otherAdmins.length === 0) {
                    throw new Error('Không thể khóa tài khoản Admin duy nhất còn lại.');
                }
            }
            target.enabled = Boolean(patch.enabled);
            if (!target.enabled) {
                this.revokeSessionsForUser(userId);
            }
        }
        if (patch.allowTokenBroker !== undefined) {
            target.allowTokenBroker = Boolean(patch.allowTokenBroker);
        }
        if (patch.linkedKeyId !== undefined) {
            target.linkedKeyId = patch.linkedKeyId;
        }
        users[idx] = target;
        this.saveUsers(sqlite, users);
        return HubSecurityManager.toSafeUser(target);
    }
    deleteUser(sqlite, userId) {
        const users = this.getUsers(sqlite);
        const target = users.find((u) => u.id === userId);
        if (!target)
            return false;
        if (target.role === 'admin') {
            const otherAdmins = users.filter((u) => u.id !== userId && u.role === 'admin' && u.enabled);
            if (otherAdmins.length === 0) {
                throw new Error('Không thể xóa tài khoản Admin duy nhất còn lại.');
            }
        }
        const next = users.filter((u) => u.id !== userId);
        this.saveUsers(sqlite, next);
        this.revokeSessionsForUser(userId);
        return true;
    }
    getAdminAuthConfig(sqlite) {
        const users = this.getUsers(sqlite);
        const hasAdminUser = users.some((u) => u.role === 'admin' && u.enabled);
        const localBypassRaw = sqlite.getSetting(SETTING_ADMIN_LOCAL_BYPASS);
        return {
            enabled: hasAdminUser,
            hasAdminUser,
            usersCount: users.length,
            allowLocalhostBypass: localBypassRaw === null ? true : localBypassRaw !== 'false'
        };
    }
    /**
     * Tương thích ngược: đặt/cập nhật mật khẩu cho tài khoản `admin` mặc định.
     */
    setAdminPassword(sqlite, newPassword, allowLocalhostBypass) {
        const trimmed = String(newPassword || '').trim();
        if (trimmed.length < 4) {
            throw new Error('Mật khẩu Admin phải có ít nhất 4 ký tự.');
        }
        const users = this.getUsers(sqlite);
        const existingAdminIdx = users.findIndex((u) => u.role === 'admin');
        const hash = HubSecurityManager.hashPassword(trimmed);
        if (existingAdminIdx >= 0) {
            users[existingAdminIdx] = {
                ...users[existingAdminIdx],
                passwordHash: hash,
                enabled: true
            };
        }
        else {
            users.push({
                id: `usr_admin_${Date.now().toString(36)}`,
                username: 'admin',
                passwordHash: hash,
                role: 'admin',
                enabled: true,
                allowTokenBroker: true,
                linkedKeyId: null,
                createdAt: Date.now()
            });
        }
        this.saveUsers(sqlite, users);
        sqlite.setSetting(SETTING_ADMIN_HASH, hash);
        if (allowLocalhostBypass !== undefined) {
            sqlite.setSetting(SETTING_ADMIN_LOCAL_BYPASS, allowLocalhostBypass ? 'true' : 'false');
        }
        this.sessions.clear();
        return this.getAdminAuthConfig(sqlite);
    }
    updateAdminPolicy(sqlite, allowLocalhostBypass) {
        sqlite.setSetting(SETTING_ADMIN_LOCAL_BYPASS, allowLocalhostBypass ? 'true' : 'false');
        return this.getAdminAuthConfig(sqlite);
    }
    disableAdminPassword(sqlite) {
        sqlite.setSetting(SETTING_ADMIN_HASH, '');
        sqlite.setSetting(SETTING_HUB_USERS, '[]');
        this.sessions.clear();
        return this.getAdminAuthConfig(sqlite);
    }
    /**
     * Đăng nhập bằng `username` + `password` (nếu không truyền username sẽ tự tìm tài khoản `admin` đầu tiên để tương thích ngược).
     */
    verifyLogin(sqlite, usernameOrEmpty, password, clientIp) {
        const now = Date.now();
        const cleanUsername = String(usernameOrEmpty || '').trim().toLowerCase();
        const rateKey = `${clientIp}:${cleanUsername || 'admin'}`;
        const bucket = this.loginAttempts.get(rateKey);
        if (bucket && bucket.resetAt > now && bucket.count >= MAX_LOGIN_ATTEMPTS) {
            const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
            return {
                ok: false,
                error: `Quá nhiều lần nhập sai mật khẩu. Vui lòng thử lại sau ${retryAfterSeconds} giây.`,
                retryAfterSeconds
            };
        }
        const users = this.getUsers(sqlite);
        if (users.length === 0) {
            return { ok: true };
        }
        const target = cleanUsername
            ? users.find((u) => u.username.toLowerCase() === cleanUsername)
            : users.find((u) => u.role === 'admin') || users[0];
        if (!target || !target.enabled || !HubSecurityManager.verifyPasswordHash(String(password || ''), target.passwordHash)) {
            const nextCount = bucket && bucket.resetAt > now ? bucket.count + 1 : 1;
            this.loginAttempts.set(rateKey, {
                count: nextCount,
                resetAt: bucket && bucket.resetAt > now ? bucket.resetAt : now + LOGIN_WINDOW_MS
            });
            return {
                ok: false,
                error: target && !target.enabled ? 'Tài khoản này đã bị khóa.' : 'Tên đăng nhập hoặc mật khẩu không chính xác.'
            };
        }
        this.loginAttempts.delete(rateKey);
        target.lastLoginAt = now;
        this.saveUsers(sqlite, users);
        const sessionToken = crypto_1.default.randomBytes(32).toString('hex');
        this.sessions.set(sessionToken, {
            token: sessionToken,
            userId: target.id,
            username: target.username,
            role: target.role,
            createdAt: now,
            expiresAt: now + SESSION_TTL_MS
        });
        return {
            ok: true,
            sessionToken,
            user: HubSecurityManager.toSafeUser(target)
        };
    }
    // Giữ alias tương thích ngược với caller cũ
    verifyAdminLogin(sqlite, password, clientIp) {
        return this.verifyLogin(sqlite, '', password, clientIp);
    }
    revokeSession(sessionToken) {
        if (sessionToken) {
            this.sessions.delete(sessionToken);
        }
    }
    revokeSessionsForUser(userId) {
        for (const [tok, sess] of this.sessions.entries()) {
            if (sess.userId === userId) {
                this.sessions.delete(tok);
            }
        }
    }
    extractSessionToken(req) {
        const headerToken = req.headers['x-admin-token'] || req.headers['x-session-token'];
        if (typeof headerToken === 'string' && headerToken.trim()) {
            return headerToken.trim();
        }
        const cookieHeader = req.headers.cookie;
        if (typeof cookieHeader === 'string' && cookieHeader.length > 0) {
            for (const part of cookieHeader.split(';')) {
                const idx = part.indexOf('=');
                if (idx === -1)
                    continue;
                const k = part.slice(0, idx).trim();
                const v = part.slice(idx + 1).trim();
                if (k === exports.ADMIN_COOKIE_NAME && v) {
                    return decodeURIComponent(v);
                }
            }
        }
        return null;
    }
    getRequestSession(sqlite, req) {
        const token = this.extractSessionToken(req);
        if (!token)
            return null;
        const sess = this.sessions.get(token);
        if (!sess)
            return null;
        if (sess.expiresAt <= Date.now()) {
            this.sessions.delete(token);
            return null;
        }
        const user = this.getUserById(sqlite, sess.userId);
        if (!user || !user.enabled) {
            this.sessions.delete(token);
            return null;
        }
        return { ...sess, role: user.role, username: user.username };
    }
    isRequestAdminAuthenticated(sqlite, req) {
        const cfg = this.getAdminAuthConfig(sqlite);
        if (!cfg.enabled) {
            return true;
        }
        if (cfg.allowLocalhostBypass && HubSecurityManager.isDirectLoopbackRequest(req)) {
            return true;
        }
        const sess = this.getRequestSession(sqlite, req);
        return Boolean(sess && sess.role === 'admin');
    }
    /* ======================================================================
       VIRTUAL API KEY SCOPES & CLIENT TELEMETRY
       ====================================================================== */
    getKeyScopesMap(sqlite) {
        try {
            const raw = sqlite.getSetting(SETTING_KEY_SCOPES);
            if (!raw)
                return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        }
        catch {
            return {};
        }
    }
    getKeyScope(sqlite, keyId) {
        const map = this.getKeyScopesMap(sqlite);
        return {
            allowTokenBroker: Boolean(map[keyId]?.allowTokenBroker)
        };
    }
    setKeyScope(sqlite, keyId, scope) {
        const map = this.getKeyScopesMap(sqlite);
        const updated = {
            allowTokenBroker: Boolean(scope.allowTokenBroker ?? map[keyId]?.allowTokenBroker ?? false)
        };
        map[keyId] = updated;
        sqlite.setSetting(SETTING_KEY_SCOPES, JSON.stringify(map));
        return updated;
    }
    deleteKeyScope(sqlite, keyId) {
        const map = this.getKeyScopesMap(sqlite);
        if (keyId in map) {
            delete map[keyId];
            sqlite.setSetting(SETTING_KEY_SCOPES, JSON.stringify(map));
        }
    }
    recordClientActivity(keyId, keyName, clientIp, reqPath) {
        const existing = this.clientTelemetry.get(keyId);
        this.clientTelemetry.set(keyId, {
            keyId,
            keyName,
            lastIp: clientIp,
            lastPath: reqPath,
            lastUsedAt: Date.now(),
            requestCount: (existing?.requestCount || 0) + 1
        });
    }
    getClientTelemetry() {
        return Array.from(this.clientTelemetry.values()).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    }
}
exports.HubSecurityManager = HubSecurityManager;
exports.hubSecurity = new HubSecurityManager();
