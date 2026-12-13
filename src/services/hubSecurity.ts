import crypto from 'crypto';
import { Request } from 'express';
import { SqliteStorage } from '../storage/sqliteStorage';

const SETTING_ADMIN_HASH = 'hub_admin_password_hash';
const SETTING_ADMIN_LOCAL_BYPASS = 'hub_admin_local_bypass';
const SETTING_KEY_SCOPES = 'hub_virtual_key_scopes';

export interface AdminAuthConfig {
  enabled: boolean;
  allowLocalhostBypass: boolean;
}

export interface KeyScopeConfig {
  allowTokenBroker: boolean;
}

interface AdminSession {
  token: string;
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
  private sessions = new Map<string, AdminSession>();
  private loginAttempts = new Map<string, LoginAttemptBucket>();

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

  public getAdminAuthConfig(sqlite: SqliteStorage): AdminAuthConfig {
    const hash = sqlite.getSetting(SETTING_ADMIN_HASH);
    const localBypassRaw = sqlite.getSetting(SETTING_ADMIN_LOCAL_BYPASS);
    return {
      enabled: Boolean(hash && hash.trim().length > 0),
      // Mặc định: cho phép bypass khi thao tác trực tiếp tại localhost, bắt buộc login khi đi qua tên miền ngoài (Cloudflare/LAN)
      allowLocalhostBypass: localBypassRaw === null ? true : localBypassRaw !== 'false'
    };
  }

  public setAdminPassword(sqlite: SqliteStorage, newPassword: string, allowLocalhostBypass?: boolean): AdminAuthConfig {
    const trimmed = String(newPassword || '').trim();
    if (trimmed.length < 4) {
      throw new Error('Mật khẩu Admin phải có ít nhất 4 ký tự.');
    }
    const hash = HubSecurityManager.hashPassword(trimmed);
    sqlite.setSetting(SETTING_ADMIN_HASH, hash);
    if (allowLocalhostBypass !== undefined) {
      sqlite.setSetting(SETTING_ADMIN_LOCAL_BYPASS, allowLocalhostBypass ? 'true' : 'false');
    }
    // Hủy toàn bộ session cũ khi đổi mật khẩu
    this.sessions.clear();
    return this.getAdminAuthConfig(sqlite);
  }

  public updateAdminPolicy(sqlite: SqliteStorage, allowLocalhostBypass: boolean): AdminAuthConfig {
    sqlite.setSetting(SETTING_ADMIN_LOCAL_BYPASS, allowLocalhostBypass ? 'true' : 'false');
    return this.getAdminAuthConfig(sqlite);
  }

  public disableAdminPassword(sqlite: SqliteStorage): AdminAuthConfig {
    sqlite.setSetting(SETTING_ADMIN_HASH, '');
    this.sessions.clear();
    return this.getAdminAuthConfig(sqlite);
  }

  public verifyAdminLogin(sqlite: SqliteStorage, password: string, clientIp: string): { ok: boolean; sessionToken?: string; error?: string; retryAfterSeconds?: number } {
    const now = Date.now();
    const bucket = this.loginAttempts.get(clientIp);
    if (bucket && bucket.resetAt > now && bucket.count >= MAX_LOGIN_ATTEMPTS) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      return {
        ok: false,
        error: `Quá nhiều lần nhập sai mật khẩu. Vui lòng thử lại sau ${retryAfterSeconds} giây.`,
        retryAfterSeconds
      };
    }

    const storedHash = sqlite.getSetting(SETTING_ADMIN_HASH) || '';
    if (!storedHash) {
      return { ok: true };
    }

    if (!HubSecurityManager.verifyPasswordHash(String(password || ''), storedHash)) {
      const nextCount = bucket && bucket.resetAt > now ? bucket.count + 1 : 1;
      this.loginAttempts.set(clientIp, {
        count: nextCount,
        resetAt: bucket && bucket.resetAt > now ? bucket.resetAt : now + LOGIN_WINDOW_MS
      });
      return { ok: false, error: 'Mật khẩu Admin không chính xác.' };
    }

    this.loginAttempts.delete(clientIp);
    const sessionToken = crypto.randomBytes(32).toString('hex');
    this.sessions.set(sessionToken, {
      token: sessionToken,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS
    });
    return { ok: true, sessionToken };
  }

  public revokeSession(sessionToken: string | null | undefined): void {
    if (sessionToken) {
      this.sessions.delete(sessionToken);
    }
  }

  public extractSessionToken(req: Request): string | null {
    const headerToken = req.headers['x-admin-token'];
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

  public isRequestAdminAuthenticated(sqlite: SqliteStorage, req: Request): boolean {
    const cfg = this.getAdminAuthConfig(sqlite);
    if (!cfg.enabled) {
      return true;
    }
    if (cfg.allowLocalhostBypass && HubSecurityManager.isDirectLoopbackRequest(req)) {
      return true;
    }
    const token = this.extractSessionToken(req);
    if (!token) return false;
    const sess = this.sessions.get(token);
    if (!sess) return false;
    if (sess.expiresAt <= Date.now()) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  /* ======================================================================
     VIRTUAL API KEY SCOPES (Phân quyền Token Broker cho từng Client Key)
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
}

export const hubSecurity = new HubSecurityManager();
