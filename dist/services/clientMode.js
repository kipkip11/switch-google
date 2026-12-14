"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ClientModeManager = void 0;
exports.normalizeBaseUrl = normalizeBaseUrl;
exports.maskSecret = maskSecret;
const os_1 = __importDefault(require("os"));
const SETTING_HUB_CONFIG = 'hub_node_mode_config';
function normalizeBaseUrl(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed)
        return '';
    return trimmed.replace(/\/+$/, '');
}
function maskSecret(secret) {
    if (!secret || secret.length < 8)
        return secret ? '••••' : '';
    return `${secret.slice(0, 6)}••••${secret.slice(-4)}`;
}
class ClientModeManager {
    static getConfig(sqlite) {
        const defaults = {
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
            if (!raw)
                return defaults;
            const parsed = JSON.parse(raw);
            const mode = parsed.mode === 'server' || parsed.mode === 'client' ? parsed.mode : 'standalone';
            return {
                ...defaults,
                ...parsed,
                mode,
                publicUrl: normalizeBaseUrl(parsed.publicUrl || ''),
                remoteServerUrl: normalizeBaseUrl(parsed.remoteServerUrl || ''),
                remoteClientKey: String(parsed.remoteClientKey || '').trim(),
                forwardOpenAiToServer: parsed.forwardOpenAiToServer !== false
            };
        }
        catch {
            return defaults;
        }
    }
    static getMaskedConfig(sqlite) {
        const cfg = this.getConfig(sqlite);
        return {
            ...cfg,
            remoteClientKey: maskSecret(cfg.remoteClientKey),
            hasRemoteClientKey: Boolean(cfg.remoteClientKey)
        };
    }
    static saveConfig(sqlite, patch) {
        const current = this.getConfig(sqlite);
        const nextMode = patch.mode === 'server' || patch.mode === 'client' || patch.mode === 'standalone'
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
        const updated = {
            ...current,
            mode: nextMode,
            publicUrl: patch.publicUrl !== undefined ? normalizeBaseUrl(patch.publicUrl) : current.publicUrl,
            remoteServerUrl: patch.remoteServerUrl !== undefined ? normalizeBaseUrl(patch.remoteServerUrl) : current.remoteServerUrl,
            remoteClientKey: nextKey,
            forwardOpenAiToServer: patch.forwardOpenAiToServer !== undefined
                ? Boolean(patch.forwardOpenAiToServer)
                : current.forwardOpenAiToServer,
            autoSyncToken: patch.autoSyncToken !== undefined ? Boolean(patch.autoSyncToken) : Boolean(current.autoSyncToken),
            syncIntervalMinutes: patch.syncIntervalMinutes !== undefined
                ? Math.max(5, Math.min(180, Number(patch.syncIntervalMinutes) || 35))
                : (current.syncIntervalMinutes || 35),
            lastPulledAt: patch.lastPulledAt !== undefined ? patch.lastPulledAt : current.lastPulledAt,
            lastPulledProfile: patch.lastPulledProfile !== undefined ? patch.lastPulledProfile : current.lastPulledProfile
        };
        sqlite.setSetting(SETTING_HUB_CONFIG, JSON.stringify(updated));
        return updated;
    }
    static buildClientMachineHeaders() {
        let hostname = 'client-node';
        try {
            hostname = os_1.default.hostname() || 'client-node';
        }
        catch {
            // ignore
        }
        return {
            'X-Client-Machine': hostname,
            'X-Client-Platform': `${process.platform}/${process.arch}`
        };
    }
    static async testRemoteConnection(serverUrl, clientKey) {
        const base = normalizeBaseUrl(serverUrl);
        if (!base) {
            return { ok: false, status: 400, latencyMs: 0, error: 'Thiếu URL Máy Chủ (ví dụ: https://toke.hoangquoc.click).' };
        }
        const headers = {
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
            let json = null;
            try {
                json = JSON.parse(text);
            }
            catch {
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
        }
        catch (err) {
            return {
                ok: false,
                status: 0,
                latencyMs: Date.now() - start,
                error: err?.message || 'Không thể kết nối tới máy chủ.'
            };
        }
    }
    static async pullRemoteToken(serverUrl, clientKey, options) {
        const base = normalizeBaseUrl(serverUrl);
        if (!base) {
            return { ok: false, status: 400, error: 'Chưa cấu hình URL Máy Chủ.' };
        }
        if (!clientKey || !clientKey.trim()) {
            return { ok: false, status: 400, error: 'Chưa cấu hình Client Key.' };
        }
        const params = new URLSearchParams();
        if (options?.profile)
            params.set('profile', options.profile);
        if (options?.type)
            params.set('type', options.type);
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
            let json = null;
            try {
                json = JSON.parse(text);
            }
            catch {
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
        }
        catch (err) {
            return {
                ok: false,
                status: 0,
                error: err?.message || 'Lỗi kết nối khi lấy token từ máy chủ.'
            };
        }
    }
}
exports.ClientModeManager = ClientModeManager;
