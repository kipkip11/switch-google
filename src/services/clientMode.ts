import os from 'os';
import { SqliteStorage } from '../storage/sqliteStorage';

const SETTING_HUB_CONFIG = 'hub_node_mode_config';

export type HubNodeMode = 'standalone' | 'server' | 'client';

export interface HubNodeConfig {
  mode: HubNodeMode;
  publicUrl: string;
  remoteServerUrl: string;
  remoteClientKey: string;
  forwardOpenAiToServer: boolean;
  autoSyncToken?: boolean;
  syncIntervalMinutes?: number;
  lastPulledAt?: number;
  lastPulledProfile?: string;
}

export interface RemoteTokenPayload {
  profile: string;
  email: string;
  type: string;
  access_token?: string;
  apiKey?: string;
  expiry_date?: number | null;
  expiresInSeconds?: number | null;
  fetchedAt: number;
  serverUrl?: string;
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export function maskSecret(secret: string): string {
  if (!secret || secret.length < 8) return secret ? '••••' : '';
  return `${secret.slice(0, 6)}••••${secret.slice(-4)}`;
}

export class ClientModeManager {
  public static getConfig(sqlite: SqliteStorage): HubNodeConfig {
    const defaults: HubNodeConfig = {
      mode: 'standalone',
      publicUrl: '',
      remoteServerUrl: '',
      remoteClientKey: '',
      forwardOpenAiToServer: true,
      autoSyncToken: false,
      syncIntervalMinutes: 35
    };
    try {
      const raw = sqlite.getSetting(SETTING_HUB_CONFIG);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      const mode: HubNodeMode =
        parsed.mode === 'server' || parsed.mode === 'client' ? parsed.mode : 'standalone';
      return {
        ...defaults,
        ...parsed,
        mode,
        publicUrl: normalizeBaseUrl(parsed.publicUrl || ''),
        remoteServerUrl: normalizeBaseUrl(parsed.remoteServerUrl || ''),
        remoteClientKey: String(parsed.remoteClientKey || '').trim(),
        forwardOpenAiToServer: parsed.forwardOpenAiToServer !== false
      };
    } catch {
      return defaults;
    }
  }

  public static getMaskedConfig(sqlite: SqliteStorage): HubNodeConfig & { hasRemoteClientKey: boolean } {
    const cfg = this.getConfig(sqlite);
    return {
      ...cfg,
      remoteClientKey: maskSecret(cfg.remoteClientKey),
      hasRemoteClientKey: Boolean(cfg.remoteClientKey)
    };
  }

  public static saveConfig(sqlite: SqliteStorage, patch: Partial<HubNodeConfig>): HubNodeConfig {
    const current = this.getConfig(sqlite);
    const nextMode: HubNodeMode =
      patch.mode === 'server' || patch.mode === 'client' || patch.mode === 'standalone'
        ? patch.mode
        : current.mode;

    // Giữ nguyên remoteClientKey cũ nếu UI gửi lên chuỗi đã mask (chứa '••••') hoặc undefined
    let nextKey = current.remoteClientKey;
    if (patch.remoteClientKey !== undefined) {
      const candidate = String(patch.remoteClientKey).trim();
      if (!candidate.includes('••••')) {
        nextKey = candidate;
      }
    }

    const updated: HubNodeConfig = {
      ...current,
      mode: nextMode,
      publicUrl: patch.publicUrl !== undefined ? normalizeBaseUrl(patch.publicUrl) : current.publicUrl,
      remoteServerUrl:
        patch.remoteServerUrl !== undefined ? normalizeBaseUrl(patch.remoteServerUrl) : current.remoteServerUrl,
      remoteClientKey: nextKey,
      forwardOpenAiToServer:
        patch.forwardOpenAiToServer !== undefined
          ? Boolean(patch.forwardOpenAiToServer)
          : current.forwardOpenAiToServer,
      autoSyncToken:
        patch.autoSyncToken !== undefined ? Boolean(patch.autoSyncToken) : Boolean(current.autoSyncToken),
      syncIntervalMinutes:
        patch.syncIntervalMinutes !== undefined
          ? Math.max(5, Math.min(180, Number(patch.syncIntervalMinutes) || 35))
          : (current.syncIntervalMinutes || 35),
      lastPulledAt: patch.lastPulledAt !== undefined ? patch.lastPulledAt : current.lastPulledAt,
      lastPulledProfile:
        patch.lastPulledProfile !== undefined ? patch.lastPulledProfile : current.lastPulledProfile
    };

    sqlite.setSetting(SETTING_HUB_CONFIG, JSON.stringify(updated));
    return updated;
  }

  public static buildClientMachineHeaders(): Record<string, string> {
    let hostname = 'client-node';
    try {
      hostname = os.hostname() || 'client-node';
    } catch {
      // ignore
    }
    return {
      'X-Client-Machine': hostname,
      'X-Client-Platform': `${process.platform}/${process.arch}`
    };
  }

  public static async testRemoteConnection(serverUrl: string, clientKey: string): Promise<{
    ok: boolean;
    status: number;
    latencyMs: number;
    data?: any;
    error?: string;
  }> {
    const base = normalizeBaseUrl(serverUrl);
    if (!base) {
      return { ok: false, status: 400, latencyMs: 0, error: 'Thiếu URL Máy Chủ (ví dụ: https://toke.hoangquoc.click).' };
    }
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...ClientModeManager.buildClientMachineHeaders()
    };
    if (clientKey && clientKey.trim()) {
      headers['Authorization'] = `Bearer ${clientKey.trim()}`;
    }

    const start = Date.now();
    try {
      const res = await fetch(`${base}/api/client/ping`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(12000)
      });
      const latencyMs = Date.now() - start;
      const text = await res.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // ignore non-JSON
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          latencyMs,
          error: json?.error || `HTTP ${res.status}: ${text.slice(0, 180)}`
        };
      }
      return { ok: true, status: res.status, latencyMs, data: json };
    } catch (err: any) {
      return {
        ok: false,
        status: 0,
        latencyMs: Date.now() - start,
        error: err?.message || 'Không thể kết nối tới máy chủ.'
      };
    }
  }

  public static async pullRemoteToken(
    serverUrl: string,
    clientKey: string,
    options?: { profile?: string; type?: string }
  ): Promise<{ ok: boolean; status: number; token?: RemoteTokenPayload; error?: string }> {
    const base = normalizeBaseUrl(serverUrl);
    if (!base) {
      return { ok: false, status: 400, error: 'Chưa cấu hình URL Máy Chủ.' };
    }
    if (!clientKey || !clientKey.trim()) {
      return { ok: false, status: 400, error: 'Chưa cấu hình Client Key.' };
    }

    const params = new URLSearchParams();
    if (options?.profile) params.set('profile', options.profile);
    if (options?.type) params.set('type', options.type);
    const qs = params.toString() ? `?${params.toString()}` : '';

    try {
      const res = await fetch(`${base}/api/client/token${qs}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${clientKey.trim()}`,
          Accept: 'application/json',
          ...ClientModeManager.buildClientMachineHeaders()
        },
        signal: AbortSignal.timeout(15000)
      });
      const text = await res.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // ignore
      }
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: json?.error || `HTTP ${res.status}: ${text.slice(0, 200)}`
        };
      }
      return {
        ok: true,
        status: res.status,
        token: {
          ...json,
          serverUrl: base
        }
      };
    } catch (err: any) {
      return {
        ok: false,
        status: 0,
        error: err?.message || 'Lỗi kết nối khi lấy token từ máy chủ.'
      };
    }
  }
}
