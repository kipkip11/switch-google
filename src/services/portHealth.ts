import type { GoogleProfile, ProfileType } from '../auth/storage';

/**
 * PortHealth — máy trạng thái sức khỏe port & liên kết transport dự phòng (Giai đoạn 2).
 *
 * Mỗi port logic (profile chính) có thể gắn một `fallbackProfile` (api_key / web_session /
 * oauth / token khác). Khi port chính bị policy block (hoặc tạm khóa), `resolvePortTransport`
 * sẽ trả về transport dự phòng để request tiếp tục phục vụ mà không cần đổi cổng thủ công.
 */

/** Backoff probe nền cho tài khoản policy block: 6h → 24h → 72h → 7d. */
export const POLICY_PROBE_BACKOFF_MS: number[] = [
  6 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
  72 * 60 * 60 * 1000,
  7 * 24 * 60 * 60 * 1000
];

/** Các loại profile có thể dùng làm transport dự phòng cho một port Google. */
export const FALLBACK_TRANSPORT_TYPES: ProfileType[] = ['api_key', 'web_session', 'oauth', 'token'];

export type PortTransportKind = 'cloudcode' | 'web_session' | 'api_key' | 'agy_acp' | 'other';

export interface ResolvedPortTransport {
  logicalProfile: string;
  effectiveProfile: string;
  transport: PortTransportKind;
  viaFallback: boolean;
  /** Lý do không dùng được transport dự phòng (nếu có) để hiển thị UI/chẩn đoán. */
  fallbackReason?: string;
}

export function getTransportKind(profile: Pick<GoogleProfile, 'type'>): PortTransportKind {
  switch (profile.type) {
    case 'web_session':
      return 'web_session';
    case 'api_key':
      return 'api_key';
    case 'agy_acp':
      return 'agy_acp';
    case 'oauth':
    case 'token':
    case undefined:
      return 'cloudcode';
    default:
      return 'other';
  }
}

/** Tính mốc probe nền tiếp theo theo backoff lũy tiến; probeCount là số lần probe đã thất bại. */
export function computeNextProbeAt(now: number, probeCount: number): number {
  const idx = Math.max(0, Math.min(POLICY_PROBE_BACKOFF_MS.length - 1, Math.floor(probeCount || 0)));
  return now + POLICY_PROBE_BACKOFF_MS[idx];
}

/** Kiểm tra cờ khóa lưu bền vững trên profile (không xét trạng thái in-memory của rotator). */
export function isProfileBlockedPersisted(profile: Pick<GoogleProfile, 'isBlockedAntigravity' | 'bannedUntil' | 'blockType'>, now = Date.now()): boolean {
  if (!profile.isBlockedAntigravity) return false;
  if (profile.blockType === 'policy') return true;
  if (profile.bannedUntil && profile.bannedUntil > now) return true;
  // Legacy: isBlockedAntigravity=true không có bannedUntil = khóa thủ công/vĩnh viễn
  if (!profile.bannedUntil) return true;
  return false;
}

export interface ResolvePortTransportOptions {
  now?: number;
  isPrimaryBlocked?: (profile: GoogleProfile) => boolean;
  isFallbackBlocked?: (profile: GoogleProfile) => boolean;
  isDisabled?: (name: string) => boolean;
}

/**
 * Chọn transport thực tế cho một port logic dựa trên health state + fallbackProfile.
 * - Port chính khỏe -> dùng chính nó (viaFallback=false).
 * - Port chính bị khóa/ban + có fallbackProfile hợp lệ, không bị tắt/khóa -> dùng fallback (viaFallback=true).
 */
export function resolvePortTransport(
  primary: GoogleProfile,
  allProfiles: Record<string, GoogleProfile>,
  options?: ResolvePortTransportOptions
): ResolvedPortTransport {
  const now = options?.now ?? Date.now();
  const base: ResolvedPortTransport = {
    logicalProfile: primary.name,
    effectiveProfile: primary.name,
    transport: getTransportKind(primary),
    viaFallback: false
  };

  const primaryBlocked = options?.isPrimaryBlocked
    ? options.isPrimaryBlocked(primary)
    : isProfileBlockedPersisted(primary, now);
  if (!primaryBlocked) {
    return base;
  }

  const fallbackName = String(primary.fallbackProfile || '').trim();
  if (!fallbackName) {
    return { ...base, fallbackReason: 'Chưa cấu hình transport dự phòng cho cổng này' };
  }
  if (fallbackName === primary.name) {
    return { ...base, fallbackReason: 'Cổng dự phòng không thể trùng chính nó' };
  }
  if (options?.isDisabled?.(fallbackName)) {
    return { ...base, fallbackReason: `Cổng dự phòng [${fallbackName}] đang bị rút cáp/tắt` };
  }
  const fallback = allProfiles[fallbackName];
  if (!fallback) {
    return { ...base, fallbackReason: `Không tìm thấy profile dự phòng [${fallbackName}]` };
  }
  if (!FALLBACK_TRANSPORT_TYPES.includes((fallback.type || 'oauth') as ProfileType)) {
    return {
      ...base,
      fallbackReason: `Loại profile dự phòng [${fallback.type || 'oauth'}] không hỗ trợ làm transport dự phòng`
    };
  }
  if (fallback.type === 'web_session' && !fallback.cookies) {
    return { ...base, fallbackReason: `Cổng dự phòng Web [${fallbackName}] chưa có cookie phiên` };
  }
  const fallbackBlocked = options?.isFallbackBlocked
    ? options.isFallbackBlocked(fallback)
    : isProfileBlockedPersisted(fallback, now);
  if (fallbackBlocked) {
    return { ...base, fallbackReason: `Cổng dự phòng [${fallbackName}] cũng đang bị khóa/ban` };
  }

  return {
    logicalProfile: primary.name,
    effectiveProfile: fallback.name,
    transport: getTransportKind(fallback),
    viaFallback: true
  };
}
