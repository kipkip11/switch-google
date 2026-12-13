import { Express, Request, Response, NextFunction } from 'express';
import { ProfileManager } from '../profiles/manager';
import { AccountRotator } from '../profiles/rotator';
import { ProfileType, VirtualApiKey } from '../auth/storage';
import { ADMIN_COOKIE_NAME, hubSecurity, HubSecurityManager } from '../services/hubSecurity';
import { ClientModeManager } from '../services/clientMode';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pkg = require('../../package.json');

function isSecureRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || proto === 'https');
}

function buildSessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function resolveBearerClientKey(manager: ProfileManager, req: Request): VirtualApiKey | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const raw = auth.slice(7).trim();
  if (!raw) return null;
  const keys = manager.getApiKeys();
  return keys.find((k) => k.key === raw) || null;
}

/**
 * Middleware khóa bảo mật toàn bộ `/api/*` khi hệ thống tài khoản / Admin Auth được bật.
 * - Miễn trừ: `/api/auth/status`, `/api/auth/me`, `/api/auth/setup-admin`, `/api/auth/login`, `/api/auth/logout`, `/api/client/*` (dùng Client Key riêng), và `/api/portal/*` (tự kiểm tra phiên đăng nhập của cả `admin` và `user`).
 * - Tài khoản `role: 'user'` gọi vào API quản trị (`/api/profiles`, `/api/users`, `/api/system`, ...) bị chặn `403`.
 */
export function createAdminAuthMiddleware(
  manager: ProfileManager,
  security: HubSecurityManager = hubSecurity
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.path.startsWith('/api/')) {
      return next();
    }
    if (
      req.path === '/api/auth/status' ||
      req.path === '/api/auth/me' ||
      req.path === '/api/auth/setup-admin' ||
      req.path === '/api/auth/login' ||
      req.path === '/api/auth/logout' ||
      req.path.startsWith('/api/client/') ||
      req.path.startsWith('/api/portal/')
    ) {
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

/**
 * Đăng ký các endpoint:
 * - `/api/auth/*`: Khởi tạo Admin, Đăng nhập (Username + Password), Đăng xuất, Trạng thái phiên
 * - `/api/users/*`: Quản lý tài khoản đăng nhập (`admin` / `user`)
 * - `/api/portal/*`: Cổng tự phục vụ cho tài khoản `user` (xem Client Key riêng & lấy Token nếu có quyền)
 * - `/api/client/*`: Token Broker API bảo mật bằng Client Key (cho máy Client kéo `access_token`)
 * - `/api/hub/*`: Cấu hình chế độ Máy Chủ / Máy Client (`standalone | server | client`) & Client Telemetry
 */
export function registerHubRoutes(
  app: Express,
  manager: ProfileManager,
  rotator: AccountRotator,
  security: HubSecurityManager = hubSecurity
): void {
  const buildAuthState = (req: Request) => {
    const sqlite = manager.getStorage().getSqlite();
    const cfg = security.getAdminAuthConfig(sqlite);
    const isLocalhost = HubSecurityManager.isDirectLoopbackRequest(req);
    const sess = security.getRequestSession(sqlite, req);
    const adminBypassed = cfg.enabled && cfg.allowLocalhostBypass && isLocalhost && !sess;
    const authenticated = !cfg.enabled || adminBypassed || Boolean(sess);
    const currentUser = sess
      ? { id: sess.userId, username: sess.username, role: sess.role }
      : adminBypassed
        ? { id: 'localhost-admin', username: 'admin (localhost)', role: 'admin' as const }
        : null;

    return {
      enabled: cfg.enabled,
      hasAdminUser: cfg.hasAdminUser,
      usersCount: cfg.usersCount,
      allowLocalhostBypass: cfg.allowLocalhostBypass,
      authenticated,
      isLocalhost,
      user: currentUser
    };
  };

  /* ========================================================================
     1. AUTHENTICATION (`/api/auth/*`)
     ======================================================================== */
  app.get('/api/auth/status', (req: Request, res: Response) => {
    res.json(buildAuthState(req));
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    res.json(buildAuthState(req));
  });

  app.post('/api/auth/setup-admin', (req: Request, res: Response) => {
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
      const login = security.verifyLogin(sqlite, user.username, password, HubSecurityManager.getClientIp(req));
      if (login.sessionToken) {
        res.setHeader('Set-Cookie', buildSessionCookie(login.sessionToken, 7 * 24 * 3600, isSecureRequest(req)));
      }
      res.json({
        success: true,
        user,
        token: login.sessionToken || null,
        message: `Đã khởi tạo tài khoản Admin [${user.username}] thành công!`
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Không thể khởi tạo tài khoản Admin.' });
    }
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const sqlite = manager.getStorage().getSqlite();
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const clientIp = HubSecurityManager.getClientIp(req);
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

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = security.extractSessionToken(req);
    security.revokeSession(token);
    res.setHeader('Set-Cookie', buildSessionCookie('', 0, isSecureRequest(req)));
    res.json({ success: true });
  });

  app.post('/api/auth/password', (req: Request, res: Response) => {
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
        const login = security.verifyLogin(sqlite, '', String(password), HubSecurityManager.getClientIp(req));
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
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Không thể cập nhật mật khẩu Admin.' });
    }
  });

  /* ========================================================================
     2. QUẢN LÝ TÀI KHOẢN ĐĂNG NHẬP (`/api/users`, CHỈ ADMIN)
     ======================================================================== */
  app.get('/api/users', (_req: Request, res: Response) => {
    const sqlite = manager.getStorage().getSqlite();
    const allKeys = new Map(manager.getApiKeys().map((k) => [k.id, k]));
    const users = security.listUsersSafe(sqlite).map((u) => {
      const linked = u.linkedKeyId ? allKeys.get(u.linkedKeyId) : undefined;
      return {
        ...u,
        linkedKeyName: linked?.name || null,
        linkedKeyPreview: linked?.key
          ? `${linked.key.slice(0, 12)}••••${linked.key.slice(-4)}`
          : null
      };
    });
    res.json({ users });
  });

  app.post('/api/users', (req: Request, res: Response) => {
    const sqlite = manager.getStorage().getSqlite();
    const { username, password, role, allowTokenBroker, autoCreateKey } = req.body || {};
    try {
      const userRole = role === 'admin' ? 'admin' : 'user';
      let linkedKeyId: string | null = null;
      let createdKey: VirtualApiKey | null = null;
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
        password,
        role: userRole,
        allowTokenBroker: Boolean(allowTokenBroker),
        linkedKeyId
      });

      res.json({
        success: true,
        user,
        createdKey: createdKey ? { id: createdKey.id, name: createdKey.name, key: createdKey.key } : null
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Không thể tạo tài khoản.' });
    }
  });

  app.put('/api/users/:id', (req: Request, res: Response) => {
    const sqlite = manager.getStorage().getSqlite();
    const { password, role, enabled, allowTokenBroker } = req.body || {};
    try {
      const updated = security.updateUser(sqlite, req.params.id, {
        password,
        role,
        enabled,
        allowTokenBroker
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
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Không thể cập nhật tài khoản.' });
    }
  });

  app.delete('/api/users/:id', (req: Request, res: Response) => {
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
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Không thể xóa tài khoản.' });
    }
  });

  /* ========================================================================
     3. CLIENT PORTAL CHO TÀI KHOẢN `user` ĐÃ ĐĂNG NHẬP (`/api/portal/*`)
     ======================================================================== */
  app.get('/api/portal/me', (req: Request, res: Response) => {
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
    const hubCfg = ClientModeManager.getConfig(sqlite);
    const originFallback = `${isSecureRequest(req) ? 'https' : 'http'}://${req.headers.host || 'localhost:1909'}`;
    const baseUrl = hubCfg.publicUrl || originFallback;
    const linkedKey = user.linkedKeyId
      ? manager.getApiKeys().find((k) => k.id === user.linkedKeyId) || null
      : null;

    res.json({
      user: HubSecurityManager.toSafeUser(user),
      apiKey: linkedKey?.key || null,
      openAiUrl: `${baseUrl}/v1`,
      tokenBrokerUrl: `${baseUrl}/api/client/token`,
      allowTokenBroker: user.allowTokenBroker
    });
  });

  app.post('/api/portal/pull-token', async (req: Request, res: Response) => {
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
      const expiresInSeconds =
        typeof nextAcc.expiry_date === 'number' && nextAcc.expiry_date > 0
          ? Math.max(0, Math.floor((nextAcc.expiry_date - now) / 1000))
          : null;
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
    } catch (err: any) {
      res.status(err?.status || 503).json({ error: err?.message || 'Không có token khả dụng trên máy chủ.' });
    }
  });

  /* ========================================================================
     4. TOKEN BROKER API CHO MÁY CLIENT (`/api/client/*`)
     ======================================================================== */
  app.get('/api/client/ping', (req: Request, res: Response) => {
    const keyRecord = resolveBearerClientKey(manager, req);
    if (!keyRecord) {
      res.status(401).json({
        error: 'Client Key không hợp lệ hoặc bị thiếu (Authorization: Bearer sk-switch-...).',
        code: 'invalid_client_key'
      });
      return;
    }

    security.recordClientActivity(keyRecord.id, keyRecord.name, HubSecurityManager.getClientIp(req), '/api/client/ping');
    const sqlite = manager.getStorage().getSqlite();
    const scope = security.getKeyScope(sqlite, keyRecord.id);
    const hubCfg = ClientModeManager.getConfig(sqlite);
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

  app.get('/api/client/profiles', (req: Request, res: Response) => {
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

    security.recordClientActivity(keyRecord.id, keyRecord.name, HubSecurityManager.getClientIp(req), '/api/client/profiles');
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

  app.get('/api/client/token', async (req: Request, res: Response) => {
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

    security.recordClientActivity(keyRecord.id, keyRecord.name, HubSecurityManager.getClientIp(req), '/api/client/token');
    const requestedProfile = typeof req.query.profile === 'string' ? req.query.profile.trim() : '';
    const requestedType = typeof req.query.type === 'string' ? req.query.type.trim() : '';

    try {
      let creds: {
        profile: string;
        email: string;
        type?: string;
        apiKey?: string;
        access_token?: string;
        expiry_date?: number | null;
      };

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
      } else {
        const allowedTypes: ProfileType[] | undefined = requestedType
          ? (requestedType.split(',').map((t) => t.trim()).filter(Boolean) as ProfileType[])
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
      const expiresInSeconds =
        typeof creds.expiry_date === 'number' && creds.expiry_date > 0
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
    } catch (err: any) {
      res.status(err?.status || 503).json({
        error: err?.message || 'Không có tài khoản/token khả dụng trên máy chủ.'
      });
    }
  });

  app.post('/api/client/report', (req: Request, res: Response) => {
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

    security.recordClientActivity(keyRecord.id, keyRecord.name, HubSecurityManager.getClientIp(req), '/api/client/report');
    const numStatus = Number(status || 200);
    if (numStatus === 429) {
      rotator.markCooldown(profile, Math.max(30, Number(durationSeconds || 120)));
    } else if (numStatus >= 200 && numStatus < 300) {
      rotator.recordSuccess(profile, 0);
    }
    res.json({ success: true, profile, status: numStatus });
  });

  /* ========================================================================
     5. CẤU HÌNH CHẾ ĐỘ MÁY CHỦ / MÁY CLIENT & CLIENT TELEMETRY (`/api/hub/*`)
     ======================================================================== */
  app.get('/api/hub/config', (_req: Request, res: Response) => {
    const sqlite = manager.getStorage().getSqlite();
    res.json({
      ...ClientModeManager.getMaskedConfig(sqlite),
      adminAuth: security.getAdminAuthConfig(sqlite),
      activeClients: security.getClientTelemetry()
    });
  });

  app.get('/api/hub/clients', (_req: Request, res: Response) => {
    res.json({ clients: security.getClientTelemetry() });
  });

  app.put('/api/hub/config', (req: Request, res: Response) => {
    const sqlite = manager.getStorage().getSqlite();
    const {
      mode,
      publicUrl,
      remoteServerUrl,
      remoteClientKey,
      forwardOpenAiToServer,
      autoSyncToken,
      syncIntervalMinutes
    } = req.body || {};
    ClientModeManager.saveConfig(sqlite, {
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
      config: ClientModeManager.getMaskedConfig(sqlite)
    });
  });

  app.post('/api/hub/test-connection', async (req: Request, res: Response) => {
    const sqlite = manager.getStorage().getSqlite();
    const saved = ClientModeManager.getConfig(sqlite);
    const serverUrl = req.body?.remoteServerUrl || saved.remoteServerUrl;
    const rawKey = req.body?.remoteClientKey;
    const clientKey =
      rawKey && !String(rawKey).includes('••••') ? String(rawKey).trim() : saved.remoteClientKey;

    const result = await ClientModeManager.testRemoteConnection(serverUrl, clientKey);
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/hub/pull-token', async (req: Request, res: Response) => {
    const sqlite = manager.getStorage().getSqlite();
    const saved = ClientModeManager.getConfig(sqlite);
    const serverUrl = req.body?.remoteServerUrl || saved.remoteServerUrl;
    const rawKey = req.body?.remoteClientKey;
    const clientKey =
      rawKey && !String(rawKey).includes('••••') ? String(rawKey).trim() : saved.remoteClientKey;

    const result = await ClientModeManager.pullRemoteToken(serverUrl, clientKey, {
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

    ClientModeManager.saveConfig(sqlite, {
      lastPulledAt: Date.now(),
      lastPulledProfile: result.token.profile
    });

    res.json({
      success: true,
      token: result.token
    });
  });
}
