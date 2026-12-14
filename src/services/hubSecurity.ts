import crypto from 'crypto';
import { Request } from 'express';
import { SqliteStorage } from '../storage/sqliteStorage';
import { CostCalculator, resolveServiceIdFromModelSpec } from './costCalculator';

const SETTING_ADMIN_HASH = 'hub_admin_password_hash';
const SETTING_ADMIN_LOCAL_BYPASS = 'hub_admin_local_bypass';
const SETTING_KEY_SCOPES = 'hub_virtual_key_scopes';
const SETTING_HUB_USERS = 'hub_users_accounts';
const SETTING_REGISTRATION_POLICY = 'hub_registration_policy';
const SETTING_MACHINE_TELEMETRY = 'hub_machine_telemetry';

export type HubUserRole = 'admin' | 'user';

export interface HubUser {
  id: string;
  username: string;
  displayName?: string;
  passwordHash: string;
  role: HubUserRole;
  enabled: boolean;
  allowTokenBroker: boolean;
  linkedKeyId?: string | null;
  /** Danh sách dịch vụ Admin cấp phép ('*' = tất cả, hoặc id provider: 'agy_acp', 'google_official', 'sandbase_ai', 'deepseek', ...) */
  allowedServices?: string[];
  /** Danh sách Combo Admin cấp phép ('*' = tất cả, hoặc combo id / name) */
  allowedCombos?: string[];
  /** Các dịch vụ User tự chọn bật trong Profile riêng của mình (nằm trong allowedServices) */
  selectedServices?: string[];
  /** Model hoặc Combo mặc định User chọn dùng trong Profile */
  preferredModel?: string;
  /** Giới hạn chi phí VNĐ cho User (0 = không giới hạn) */
  budgetLimitVnd?: number;
  createdAt: number;
  lastLoginAt?: number;
}

export interface SafeHubUser {
  id: string;
  username: string;
  displayName?: string;
  role: HubUserRole;
  enabled: boolean;
  allowTokenBroker: boolean;
  linkedKeyId?: string | null;
  allowedServices: string[];
  allowedCombos: string[];
  selectedServices: string[];
  preferredModel: string;
  budgetLimitVnd: number;
  createdAt: number;
  lastLoginAt?: number;
}

export interface RegistrationPolicy {
  allowSelfRegister: boolean;
  autoApprove: boolean;
  defaultAllowedServices: string[];
  defaultAllowedCombos: string[];
  defaultAllowTokenBroker: boolean;
  defaultBudgetLimitVnd: number;
}

export interface MachineTelemetryEntry {
  machineKey: string;
  machineName: string;
  platform?: string;
  userId?: string | null;
  username?: string | null;
  keyId: string;
  keyName: string;
  lastIp: string;
  userAgent?: string;
  lastPath: string;
  lastModel?: string;
  lastService?: string;
  firstSeenAt: number;
  lastUsedAt: number;
  requestCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costVnd: number;
  costUsd: number;
  status?: 'online' | 'idle' | 'offline';
}

export interface AdminAuthConfig {
  enabled: boolean;
  hasAdminUser: boolean;
  usersCount: number;
  allowLocalhostBypass: boolean;
}

export interface KeyScopeConfig {
  allowTokenBroker: boolean;
}

export interface ClientTelemetryEntry {
  keyId: string;
  keyName: string;
  lastIp: string;
  lastPath: string;
  lastUsedAt: number;
  requestCount: number;
}

export interface HubSession {
  token: string;
  userId: string;
  username: string;
  role: HubUserRole;
  createdAt: number;
  expiresAt: number;
}

interface LoginAttemptBucket {
  count: number;
  resetAt: number;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_LOGIN_ATTEMPTS = 10;

export const ADMIN_COOKIE_NAME = 'sg_admin_session';

export class HubSecurityManager {
  private sessions = new Map<string, HubSession>();
  private loginAttempts = new Map<string, LoginAttemptBucket>();
  private clientTelemetry = new Map<string, ClientTelemetryEntry>();

  /**
   * Kiểm tra request có thực sự xuất phát từ máy local (loopback) hay không.
   * Nếu đi qua reverse proxy / Cloudflare Tunnel (`CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`),
   * luôn coi là truy cập từ bên ngoài (không phải loopback).
   */
  public static isDirectLoopbackRequest(req: Request): boolean {
    if (
      req.headers['cf-connecting-ip'] ||
      req.headers['x-forwarded-for'] ||
      req.headers['x-real-ip'] ||
      req.headers['forwarded']
    ) {
      return false;
    }
    const remote = String(req.socket?.remoteAddress || req.ip || '').trim();
    return (
      remote === '127.0.0.1' ||
      remote === '::1' ||
      remote === '::ffff:127.0.0.1' ||
      remote === 'localhost'
    );
  }

  public static getClientIp(req: Request): string {
    const cfIp = req.headers['cf-connecting-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
    return String(req.socket?.remoteAddress || req.ip || 'unknown');
  }

  public static hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `scrypt:${salt}:${derived}`;
  }

  public static verifyPasswordHash(password: string, storedHash: string): boolean {
    if (!storedHash || !storedHash.startsWith('scrypt:')) return false;
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    try {
      const actualBuf = crypto.scryptSync(password, salt, 64);
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (actualBuf.length !== expectedBuf.length) return false;
      return crypto.timingSafeEqual(actualBuf, expectedBuf);
    } catch {
      return false;
    }
  }

  /* ======================================================================
     QUẢN LÝ TÀI KHOẢN ĐĂNG NHẬP (MULTI-USER: ADMIN & CLIENT USER)
     ====================================================================== */
  public getUsers(sqlite: SqliteStorage): HubUser[] {
    try {
      const raw = sqlite.getSetting(SETTING_HUB_USERS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore corrupted json
    }

    // Tương thích ngược: nếu trước đó chỉ đặt mật khẩu admin đơn lẻ, tự ánh xạ thành user 'admin'
    const legacyHash = sqlite.getSetting(SETTING_ADMIN_HASH);
    if (legacyHash && legacyHash.trim().length > 0) {
      const migrated: HubUser[] = [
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

  private saveUsers(sqlite: SqliteStorage, users: HubUser[]): void {
    sqlite.setSetting(SETTING_HUB_USERS, JSON.stringify(users));
    const hasAdmin = users.some((u) => u.role === 'admin' && u.enabled);
    if (!hasAdmin) {
      sqlite.setSetting(SETTING_ADMIN_HASH, '');
    }
  }

  public static toSafeUser(u: HubUser): SafeHubUser {
    const allowedServices =
      Array.isArray(u.allowedServices) && u.allowedServices.length > 0 ? u.allowedServices : ['*'];
    const allowedCombos =
      Array.isArray(u.allowedCombos) && u.allowedCombos.length > 0 ? u.allowedCombos : ['*'];
    const selectedServices =
      Array.isArray(u.selectedServices) && u.selectedServices.length > 0
        ? u.selectedServices
        : [...allowedServices];
    return {
      id: u.id,
      username: u.username,
      displayName: u.displayName || u.username,
      role: u.role,
      enabled: u.enabled,
      allowTokenBroker: u.allowTokenBroker,
      linkedKeyId: u.linkedKeyId || null,
      allowedServices,
      allowedCombos,
      selectedServices,
      preferredModel: u.preferredModel || '',
      budgetLimitVnd: Math.max(0, Number(u.budgetLimitVnd) || 0),
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt
    };
  }

  public listUsersSafe(sqlite: SqliteStorage): SafeHubUser[] {
    return this.getUsers(sqlite).map(HubSecurityManager.toSafeUser);
  }

  public getUserById(sqlite: SqliteStorage, userId: string): HubUser | null {
    return this.getUsers(sqlite).find((u) => u.id === userId) || null;
  }

  public getUserByKeyId(sqlite: SqliteStorage, keyId: string): HubUser | null {
    if (!keyId) return null;
    return this.getUsers(sqlite).find((u) => u.linkedKeyId === keyId) || null;
  }

  public getRegistrationPolicy(sqlite: SqliteStorage): RegistrationPolicy {
    const defaults: RegistrationPolicy = {
      allowSelfRegister: true,
      autoApprove: true,
      defaultAllowedServices: ['*'],
      defaultAllowedCombos: ['*'],
      defaultAllowTokenBroker: false,
      defaultBudgetLimitVnd: 0
    };
    try {
      const raw = sqlite.getSetting(SETTING_REGISTRATION_POLICY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return {
        allowSelfRegister: parsed.allowSelfRegister !== false,
        autoApprove: parsed.autoApprove !== false,
        defaultAllowedServices:
          Array.isArray(parsed.defaultAllowedServices) && parsed.defaultAllowedServices.length > 0
            ? parsed.defaultAllowedServices
            : ['*'],
        defaultAllowedCombos:
          Array.isArray(parsed.defaultAllowedCombos) && parsed.defaultAllowedCombos.length > 0
            ? parsed.defaultAllowedCombos
            : ['*'],
        defaultAllowTokenBroker: Boolean(parsed.defaultAllowTokenBroker),
        defaultBudgetLimitVnd: Math.max(0, Number(parsed.defaultBudgetLimitVnd) || 0)
      };
    } catch {
      return defaults;
    }
  }

  public saveRegistrationPolicy(sqlite: SqliteStorage, patch: Partial<RegistrationPolicy>): RegistrationPolicy {
    const cur = this.getRegistrationPolicy(sqlite);
    const next: RegistrationPolicy = {
      allowSelfRegister:
        patch.allowSelfRegister !== undefined ? Boolean(patch.allowSelfRegister) : cur.allowSelfRegister,
      autoApprove: patch.autoApprove !== undefined ? Boolean(patch.autoApprove) : cur.autoApprove,
      defaultAllowedServices:
        Array.isArray(patch.defaultAllowedServices) && patch.defaultAllowedServices.length > 0
          ? patch.defaultAllowedServices.map((s) => String(s).trim()).filter(Boolean)
          : cur.defaultAllowedServices,
      defaultAllowedCombos:
        Array.isArray(patch.defaultAllowedCombos) && patch.defaultAllowedCombos.length > 0
          ? patch.defaultAllowedCombos.map((s) => String(s).trim()).filter(Boolean)
          : cur.defaultAllowedCombos,
      defaultAllowTokenBroker:
        patch.defaultAllowTokenBroker !== undefined
          ? Boolean(patch.defaultAllowTokenBroker)
          : cur.defaultAllowTokenBroker,
      defaultBudgetLimitVnd:
        patch.defaultBudgetLimitVnd !== undefined
          ? Math.max(0, Number(patch.defaultBudgetLimitVnd) || 0)
          : cur.defaultBudgetLimitVnd
    };
    sqlite.setSetting(SETTING_REGISTRATION_POLICY, JSON.stringify(next));
    return next;
  }

  public createUser(
    sqlite: SqliteStorage,
    params: {
      username: string;
      displayName?: string;
      password: string;
      role?: HubUserRole;
      enabled?: boolean;
      allowTokenBroker?: boolean;
      linkedKeyId?: string | null;
      allowedServices?: string[];
      allowedCombos?: string[];
      selectedServices?: string[];
      preferredModel?: string;
      budgetLimitVnd?: number;
    }
  ): SafeHubUser {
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

    const role: HubUserRole = params.role === 'admin' ? 'admin' : 'user';
    const allowedServices =
      Array.isArray(params.allowedServices) && params.allowedServices.length > 0
        ? params.allowedServices.map((s) => String(s).trim()).filter(Boolean)
        : ['*'];
    const allowedCombos =
      Array.isArray(params.allowedCombos) && params.allowedCombos.length > 0
        ? params.allowedCombos.map((s) => String(s).trim()).filter(Boolean)
        : ['*'];
    const selectedServices =
      Array.isArray(params.selectedServices) && params.selectedServices.length > 0
        ? params.selectedServices.map((s) => String(s).trim()).filter(Boolean)
        : [...allowedServices];

    const user: HubUser = {
      id: `usr_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      username: cleanUser,
      displayName: String(params.displayName || cleanUser).trim().slice(0, 60),
      passwordHash: HubSecurityManager.hashPassword(cleanPw),
      role,
      enabled: params.enabled !== undefined ? Boolean(params.enabled) : true,
      allowTokenBroker: Boolean(params.allowTokenBroker ?? (role === 'admin')),
      linkedKeyId: params.linkedKeyId || null,
      allowedServices,
      allowedCombos,
      selectedServices,
      preferredModel: String(params.preferredModel || '').trim(),
      budgetLimitVnd: Math.max(0, Number(params.budgetLimitVnd) || 0),
      createdAt: Date.now()
    };

    users.push(user);
    this.saveUsers(sqlite, users);
    return HubSecurityManager.toSafeUser(user);
  }

  public updateUser(
    sqlite: SqliteStorage,
    userId: string,
    patch: {
      displayName?: string;
      password?: string;
      role?: HubUserRole;
      enabled?: boolean;
      allowTokenBroker?: boolean;
      linkedKeyId?: string | null;
      allowedServices?: string[];
      allowedCombos?: string[];
      selectedServices?: string[];
      preferredModel?: string;
      budgetLimitVnd?: number;
    }
  ): SafeHubUser | null {
    const users = this.getUsers(sqlite);
    const idx = users.findIndex((u) => u.id === userId);
    if (idx === -1) return null;

    const target = { ...users[idx] };
    if (patch.displayName !== undefined) {
      target.displayName = String(patch.displayName).trim().slice(0, 60) || target.username;
    }
    if (patch.password !== undefined && String(patch.password).trim().length > 0) {
      const pw = String(patch.password).trim();
      if (pw.length < 4) throw new Error('Mật khẩu phải có ít nhất 4 ký tự.');
      target.passwordHash = HubSecurityManager.hashPassword(pw);
      this.revokeSessionsForUser(userId, sqlite);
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
        this.revokeSessionsForUser(userId, sqlite);
      }
    }
    if (patch.allowTokenBroker !== undefined) {
      target.allowTokenBroker = Boolean(patch.allowTokenBroker);
    }
    if (patch.linkedKeyId !== undefined) {
      target.linkedKeyId = patch.linkedKeyId;
    }
    if (Array.isArray(patch.allowedServices)) {
      const cleanAllowed = patch.allowedServices.map((s) => String(s).trim()).filter(Boolean);
      target.allowedServices = cleanAllowed.length > 0 ? cleanAllowed : ['*'];
      // Lọc selectedServices để không vượt quá allowedServices mới
      if (!target.allowedServices.includes('*') && Array.isArray(target.selectedServices)) {
        const filtered = target.selectedServices.filter((s) => target.allowedServices!.includes(s));
        target.selectedServices = filtered.length > 0 ? filtered : [...target.allowedServices];
      }
    }
    if (Array.isArray(patch.allowedCombos)) {
      const cleanCombos = patch.allowedCombos.map((s) => String(s).trim()).filter(Boolean);
      target.allowedCombos = cleanCombos.length > 0 ? cleanCombos : ['*'];
    }
    if (Array.isArray(patch.selectedServices)) {
      const allowed = target.allowedServices && target.allowedServices.length > 0 ? target.allowedServices : ['*'];
      const cleanSel = patch.selectedServices
        .map((s) => String(s).trim())
        .filter((s) => s && (allowed.includes('*') || allowed.includes(s)));
      target.selectedServices = cleanSel;
    }
    if (patch.preferredModel !== undefined) {
      target.preferredModel = String(patch.preferredModel || '').trim();
    }
    if (patch.budgetLimitVnd !== undefined) {
      target.budgetLimitVnd = Math.max(0, Number(patch.budgetLimitVnd) || 0);
    }

    users[idx] = target;
    this.saveUsers(sqlite, users);
    return HubSecurityManager.toSafeUser(target);
  }

  public deleteUser(sqlite: SqliteStorage, userId: string): boolean {
    const users = this.getUsers(sqlite);
    const target = users.find((u) => u.id === userId);
    if (!target) return false;
    if (target.role === 'admin') {
      const otherAdmins = users.filter((u) => u.id !== userId && u.role === 'admin' && u.enabled);
      if (otherAdmins.length === 0) {
        throw new Error('Không thể xóa tài khoản Admin duy nhất còn lại.');
      }
    }
    const next = users.filter((u) => u.id !== userId);
    this.saveUsers(sqlite, next);
    this.revokeSessionsForUser(userId, sqlite);
    return true;
  }

  public getAdminAuthConfig(sqlite: SqliteStorage): AdminAuthConfig {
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
  public setAdminPassword(sqlite: SqliteStorage, newPassword: string, allowLocalhostBypass?: boolean): AdminAuthConfig {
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
    } else {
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
    this.clearAllSessions(sqlite);
    return this.getAdminAuthConfig(sqlite);
  }

  public updateAdminPolicy(sqlite: SqliteStorage, allowLocalhostBypass: boolean): AdminAuthConfig {
    sqlite.setSetting(SETTING_ADMIN_LOCAL_BYPASS, allowLocalhostBypass ? 'true' : 'false');
    return this.getAdminAuthConfig(sqlite);
  }

  public disableAdminPassword(sqlite: SqliteStorage): AdminAuthConfig {
    sqlite.setSetting(SETTING_ADMIN_HASH, '');
    sqlite.setSetting(SETTING_HUB_USERS, '[]');
    this.clearAllSessions(sqlite);
    return this.getAdminAuthConfig(sqlite);
  }

  /**
   * Đăng nhập bằng `username` + `password` (nếu không truyền username sẽ tự tìm tài khoản `admin` đầu tiên để tương thích ngược).
   */
  public verifyLogin(
    sqlite: SqliteStorage,
    usernameOrEmpty: string,
    password: string,
    clientIp: string
  ): {
    ok: boolean;
    sessionToken?: string;
    user?: SafeHubUser;
    error?: string;
    retryAfterSeconds?: number;
  } {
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

    this.lastSqlite = sqlite;
    this.ensureSessionsLoaded(sqlite);
    const sessionToken = crypto.randomBytes(32).toString('hex');
    this.sessions.set(sessionToken, {
      token: sessionToken,
      userId: target.id,
      username: target.username,
      role: target.role,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS
    });
    this.savePersistedSessions(sqlite);

    return {
      ok: true,
      sessionToken,
      user: HubSecurityManager.toSafeUser(target)
    };
  }

  // Giữ alias tương thích ngược với caller cũ
  public verifyAdminLogin(sqlite: SqliteStorage, password: string, clientIp: string) {
    return this.verifyLogin(sqlite, '', password, clientIp);
  }

  private static readonly SETTING_HUB_SESSIONS = 'hub_sessions_store';
  private static readonly MAX_PERSISTED_SESSIONS = 100;
  private lastSqlite: SqliteStorage | null = null;
  private persistedLoaded = false;

  private ensureSessionsLoaded(sqlite: SqliteStorage): void {
    this.lastSqlite = sqlite;
    if (this.persistedLoaded) return;
    this.persistedLoaded = true;
    const raw = sqlite.getSetting(HubSecurityManager.SETTING_HUB_SESSIONS);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      let pruned = false;
      for (const item of parsed) {
        if (
          item &&
          typeof item.token === 'string' &&
          typeof item.userId === 'string' &&
          typeof item.expiresAt === 'number'
        ) {
          if (item.expiresAt > now) {
            if (!this.sessions.has(item.token)) {
              this.sessions.set(item.token, item as HubSession);
            }
          } else {
            pruned = true;
          }
        }
      }
      if (pruned) {
        this.savePersistedSessions(sqlite);
      }
    } catch {
      // Ignore malformed session store
    }
  }

  private savePersistedSessions(sqlite: SqliteStorage): void {
    this.lastSqlite = sqlite;
    const now = Date.now();
    const active: HubSession[] = [];
    for (const [tok, sess] of this.sessions.entries()) {
      if (sess.expiresAt <= now) {
        this.sessions.delete(tok);
      } else {
        active.push(sess);
      }
    }
    if (active.length > HubSecurityManager.MAX_PERSISTED_SESSIONS) {
      active.sort((a, b) => b.createdAt - a.createdAt);
      const keep = new Set(active.slice(0, HubSecurityManager.MAX_PERSISTED_SESSIONS).map((s) => s.token));
      for (const tok of this.sessions.keys()) {
        if (!keep.has(tok)) this.sessions.delete(tok);
      }
      active.length = HubSecurityManager.MAX_PERSISTED_SESSIONS;
    }
    sqlite.setSetting(HubSecurityManager.SETTING_HUB_SESSIONS, JSON.stringify(active));
  }

  private clearAllSessions(sqlite: SqliteStorage): void {
    this.lastSqlite = sqlite;
    this.persistedLoaded = true;
    this.sessions.clear();
    sqlite.setSetting(HubSecurityManager.SETTING_HUB_SESSIONS, '[]');
  }

  public revokeSession(sessionToken: string | null | undefined, sqlite?: SqliteStorage): void {
    if (!sessionToken) return;
    const db = sqlite || this.lastSqlite;
    if (db) this.ensureSessionsLoaded(db);
    this.sessions.delete(sessionToken);
    if (db) this.savePersistedSessions(db);
  }

  public revokeSessionsForUser(userId: string, sqlite?: SqliteStorage): void {
    const db = sqlite || this.lastSqlite;
    if (db) this.ensureSessionsLoaded(db);
    let changed = false;
    for (const [tok, sess] of this.sessions.entries()) {
      if (sess.userId === userId) {
        this.sessions.delete(tok);
        changed = true;
      }
    }
    if (db && changed) this.savePersistedSessions(db);
  }

  public extractSessionToken(req: Request): string | null {
    const headerToken = req.headers['x-admin-token'] || req.headers['x-session-token'];
    if (typeof headerToken === 'string' && headerToken.trim()) {
      return headerToken.trim();
    }
    const cookieHeader = req.headers.cookie;
    if (typeof cookieHeader === 'string' && cookieHeader.length > 0) {
      for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k === ADMIN_COOKIE_NAME && v) {
          return decodeURIComponent(v);
        }
      }
    }
    return null;
  }

  public getRequestSession(sqlite: SqliteStorage, req: Request): HubSession | null {
    const token = this.extractSessionToken(req);
    if (!token) return null;
    this.ensureSessionsLoaded(sqlite);
    const sess = this.sessions.get(token);
    if (!sess) return null;
    if (sess.expiresAt <= Date.now()) {
      this.sessions.delete(token);
      this.savePersistedSessions(sqlite);
      return null;
    }
    const user = this.getUserById(sqlite, sess.userId);
    if (!user || !user.enabled) {
      this.sessions.delete(token);
      this.savePersistedSessions(sqlite);
      return null;
    }
    return { ...sess, role: user.role, username: user.username };
  }

  public isRequestAdminAuthenticated(sqlite: SqliteStorage, req: Request): boolean {
    const cfg = this.getAdminAuthConfig(sqlite);
    if (!cfg.enabled) {
      return true;
    }
    // Ưu tiên kiểm tra phiên đăng nhập hiện tại trước: nếu đang giữ session `user` trên localhost thì vẫn phải bị từ chối quyền Admin!
    const sess = this.getRequestSession(sqlite, req);
    if (sess) {
      return sess.role === 'admin';
    }
    if (cfg.allowLocalhostBypass && HubSecurityManager.isDirectLoopbackRequest(req)) {
      return true;
    }
    return false;
  }

  /**
   * Kiểm tra một model cụ thể có thuộc danh sách dịch vụ Admin cấp cho User (và User đã chọn nếu bật lọc) hay không.
   */
  public static isServiceAllowedForUser(user: HubUser | null | undefined, serviceId: string): boolean {
    if (!user || user.role === 'admin') return true;
    const allowed = Array.isArray(user.allowedServices) && user.allowedServices.length > 0
      ? user.allowedServices
      : ['*'];
    if (!allowed.includes('*') && !allowed.includes(serviceId)) {
      return false;
    }
    return true;
  }

  public static isModelAllowedForUser(user: HubUser | null | undefined, modelSpec: string): boolean {
    if (!user || user.role === 'admin') return true;
    const serviceId = resolveServiceIdFromModelSpec(modelSpec);
    return HubSecurityManager.isServiceAllowedForUser(user, serviceId);
  }

  public static isComboAllowedForUser(
    user: HubUser | null | undefined,
    combo: { id: string; name: string }
  ): boolean {
    if (!user || user.role === 'admin') return true;
    const allowed = Array.isArray(user.allowedCombos) && user.allowedCombos.length > 0
      ? user.allowedCombos
      : ['*'];
    return allowed.includes('*') || allowed.includes(combo.id) || allowed.includes(combo.name);
  }

  /* ======================================================================
     VIRTUAL API KEY SCOPES & PERSISTENT MACHINE TELEMETRY
     ====================================================================== */
  public getKeyScopesMap(sqlite: SqliteStorage): Record<string, KeyScopeConfig> {
    try {
      const raw = sqlite.getSetting(SETTING_KEY_SCOPES);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  public getKeyScope(sqlite: SqliteStorage, keyId: string): KeyScopeConfig {
    const map = this.getKeyScopesMap(sqlite);
    return {
      allowTokenBroker: Boolean(map[keyId]?.allowTokenBroker)
    };
  }

  public setKeyScope(sqlite: SqliteStorage, keyId: string, scope: Partial<KeyScopeConfig>): KeyScopeConfig {
    const map = this.getKeyScopesMap(sqlite);
    const updated: KeyScopeConfig = {
      allowTokenBroker: Boolean(scope.allowTokenBroker ?? map[keyId]?.allowTokenBroker ?? false)
    };
    map[keyId] = updated;
    sqlite.setSetting(SETTING_KEY_SCOPES, JSON.stringify(map));
    return updated;
  }

  public deleteKeyScope(sqlite: SqliteStorage, keyId: string): void {
    const map = this.getKeyScopesMap(sqlite);
    if (keyId in map) {
      delete map[keyId];
      sqlite.setSetting(SETTING_KEY_SCOPES, JSON.stringify(map));
    }
  }

  public static extractMachineIdentity(req: Request, keyId: string): {
    machineKey: string;
    machineName: string;
    platform: string;
    userAgent: string;
    ip: string;
  } {
    const ip = HubSecurityManager.getClientIp(req);
    const headerMachine = String(req.headers['x-client-machine'] || req.headers['x-machine-name'] || '').trim();
    const headerPlatform = String(req.headers['x-client-platform'] || '').trim();
    const userAgent = String(req.headers['user-agent'] || '').trim().slice(0, 140);
    const fallbackLabel = headerMachine || (ip === '127.0.0.1' || ip === '::1' ? 'localhost' : ip);
    const machineKey = `${keyId}:${fallbackLabel}`.slice(0, 120);
    return {
      machineKey,
      machineName: headerMachine || `Máy (${ip})`,
      platform: headerPlatform || (userAgent.includes('Windows') ? 'win32' : userAgent.includes('Mac') ? 'darwin' : 'unknown'),
      userAgent,
      ip
    };
  }

  private loadPersistedMachines(sqlite: SqliteStorage): Record<string, MachineTelemetryEntry> {
    try {
      const raw = sqlite.getSetting(SETTING_MACHINE_TELEMETRY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private savePersistedMachines(sqlite: SqliteStorage, map: Record<string, MachineTelemetryEntry>): void {
    const entries = Object.values(map).sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, 200);
    const trimmed: Record<string, MachineTelemetryEntry> = {};
    for (const e of entries) trimmed[e.machineKey] = e;
    sqlite.setSetting(SETTING_MACHINE_TELEMETRY, JSON.stringify(trimmed));
  }

  public recordClientActivity(
    keyId: string,
    keyName: string,
    clientIp: string,
    reqPath: string,
    options?: {
      sqlite?: SqliteStorage;
      machineKey?: string;
      machineName?: string;
      platform?: string;
      userAgent?: string;
      userId?: string | null;
      username?: string | null;
      model?: string;
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
      incrementRequest?: boolean;
    }
  ): void {
    const now = Date.now();
    if (options?.incrementRequest !== false) {
      const existing = this.clientTelemetry.get(keyId);
      this.clientTelemetry.set(keyId, {
        keyId,
        keyName,
        lastIp: clientIp,
        lastPath: reqPath,
        lastUsedAt: now,
        requestCount: (existing?.requestCount || 0) + 1
      });
    }

    if (!options?.sqlite) return;
    const sqlite = options.sqlite;
    const machineKey = options.machineKey || `${keyId}:${clientIp}`;
    const map = this.loadPersistedMachines(sqlite);
    const cur = map[machineKey];
    const pTok = Math.max(0, Number(options.promptTokens || 0));
    const cTok = Math.max(0, Number(options.completionTokens || 0));
    const tTok = Math.max(0, Number(options.totalTokens || (pTok + cTok)));
    const cost = tTok > 0 && options.model
      ? CostCalculator.calculateCost(sqlite, {
          model: options.model,
          promptTokens: pTok,
          completionTokens: cTok,
          totalTokens: tTok
        })
      : { costVnd: 0, costUsd: 0, serviceId: cur?.lastService || '' };

    const owner = options.userId ? { id: options.userId, username: options.username || '' } : this.getUserByKeyId(sqlite, keyId);
    map[machineKey] = {
      machineKey,
      machineName: options.machineName || cur?.machineName || `Máy (${clientIp})`,
      platform: options.platform || cur?.platform || 'unknown',
      userId: owner?.id || cur?.userId || null,
      username: owner?.username || cur?.username || null,
      keyId,
      keyName: keyName || cur?.keyName || keyId,
      lastIp: clientIp,
      userAgent: options.userAgent || cur?.userAgent || '',
      lastPath: reqPath || cur?.lastPath || '/',
      lastModel: options.model || cur?.lastModel || '',
      lastService: options.model ? resolveServiceIdFromModelSpec(options.model) : (cur?.lastService || ''),
      firstSeenAt: cur?.firstSeenAt || now,
      lastUsedAt: now,
      requestCount: (cur?.requestCount || 0) + (options.incrementRequest === false ? 0 : 1),
      promptTokens: (cur?.promptTokens || 0) + pTok,
      completionTokens: (cur?.completionTokens || 0) + cTok,
      totalTokens: (cur?.totalTokens || 0) + tTok,
      costVnd: Math.round(((cur?.costVnd || 0) + cost.costVnd) * 100) / 100,
      costUsd: Math.round(((cur?.costUsd || 0) + cost.costUsd) * 1_000_000) / 1_000_000
    };
    this.savePersistedMachines(sqlite, map);
  }

  public getMachineTelemetry(sqlite: SqliteStorage, filterUserId?: string): MachineTelemetryEntry[] {
    const map = this.loadPersistedMachines(sqlite);
    const now = Date.now();
    let list = Object.values(map);
    if (filterUserId) {
      const user = this.getUserById(sqlite, filterUserId);
      list = list.filter((m) => m.userId === filterUserId || (user?.linkedKeyId && m.keyId === user.linkedKeyId));
    }
    return list
      .map((m) => {
        const ageMs = now - (m.lastUsedAt || 0);
        const status: 'online' | 'idle' | 'offline' =
          ageMs < 5 * 60_000 ? 'online' : ageMs < 60 * 60_000 ? 'idle' : 'offline';
        return { ...m, status };
      })
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }

  public getUserBillingSummary(sqlite: SqliteStorage, userId: string): {
    totalRequests: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costVnd: number;
    costUsd: number;
    machinesCount: number;
    onlineMachinesCount: number;
  } {
    const machines = this.getMachineTelemetry(sqlite, userId);
    const user = this.getUserById(sqlite, userId);

    // Kết hợp usage_logs cho các request có ghi exact virtualKey (nhưng ưu tiên tránh đếm trùng với machines nếu machines đã ghi)
    // Thực tế recordClientActivity ghi trực tiếp từ các request /v1 đã hoàn tất + /api/client/* nên machines là nguồn chính xác theo máy!
    let totalRequests = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    let costVnd = 0;
    let costUsd = 0;
    let onlineMachinesCount = 0;

    for (const m of machines) {
      totalRequests += m.requestCount || 0;
      promptTokens += m.promptTokens || 0;
      completionTokens += m.completionTokens || 0;
      totalTokens += m.totalTokens || 0;
      costVnd += m.costVnd || 0;
      costUsd += m.costUsd || 0;
      if (m.status === 'online') onlineMachinesCount += 1;
    }

    // Nếu chưa có bản ghi machine token (ví dụ log cũ từ usage_logs có virtualKey khớp linkedKeyId), fallback tính từ usage_logs
    if (totalTokens === 0 && user?.linkedKeyId) {
      const logs = sqlite.getUsageLogs(10000).filter((l) => l.virtualKey === user.linkedKeyId);
      for (const l of logs) {
        totalRequests += 1;
        promptTokens += l.promptTokens || 0;
        completionTokens += l.completionTokens || 0;
        totalTokens += l.totalTokens || 0;
        const c = CostCalculator.calculateCost(sqlite, l);
        costVnd += c.costVnd;
        costUsd += c.costUsd;
      }
    }

    return {
      totalRequests,
      promptTokens,
      completionTokens,
      totalTokens,
      costVnd: Math.round(costVnd * 100) / 100,
      costUsd: Math.round(costUsd * 1_000_000) / 1_000_000,
      machinesCount: machines.length,
      onlineMachinesCount
    };
  }

  public getClientTelemetry(): ClientTelemetryEntry[] {
    return Array.from(this.clientTelemetry.values()).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  }
}

export const hubSecurity = new HubSecurityManager();
