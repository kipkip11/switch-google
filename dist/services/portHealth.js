"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FALLBACK_TRANSPORT_TYPES = exports.POLICY_PROBE_BACKOFF_MS = void 0;
exports.getTransportKind = getTransportKind;
exports.computeNextProbeAt = computeNextProbeAt;
exports.isProfileBlockedPersisted = isProfileBlockedPersisted;
exports.resolvePortTransport = resolvePortTransport;
/**
 * PortHealth — máy trạng thái sức khỏe port & liên kết transport dự phòng (Giai đoạn 2).
 *
 * Mỗi port logic (profile chính) có thể gắn một `fallbackProfile` (api_key / web_session /
 * oauth / token khác). Khi port chính bị policy block (hoặc tạm khóa), `resolvePortTransport`
 * sẽ trả về transport dự phòng để request tiếp tục phục vụ mà không cần đổi cổng thủ công.
 */
/** Backoff probe nền cho tài khoản policy block: 6h → 24h → 72h → 7d. */
exports.POLICY_PROBE_BACKOFF_MS = [
    6 * 60 * 60 * 1000,
    24 * 60 * 60 * 1000,
    72 * 60 * 60 * 1000,
    7 * 24 * 60 * 60 * 1000
];
/** Các loại profile có thể dùng làm transport dự phòng cho một port Google. */
exports.FALLBACK_TRANSPORT_TYPES = ['api_key', 'web_session', 'oauth', 'token'];
function getTransportKind(profile) {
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
function computeNextProbeAt(now, probeCount) {
    const idx = Math.max(0, Math.min(exports.POLICY_PROBE_BACKOFF_MS.length - 1, Math.floor(probeCount || 0)));
    return now + exports.POLICY_PROBE_BACKOFF_MS[idx];
}
/** Kiểm tra cờ khóa lưu bền vững trên profile (không xét trạng thái in-memory của rotator). */
function isProfileBlockedPersisted(profile, now = Date.now()) {
    if (!profile.isBlockedAntigravity)
        return false;
    if (profile.blockType === 'policy')
        return true;
    if (profile.bannedUntil && profile.bannedUntil > now)
        return true;
    // Legacy: isBlockedAntigravity=true không có bannedUntil = khóa thủ công/vĩnh viễn
    if (!profile.bannedUntil)
        return true;
    return false;
}
/**
 * Chọn transport thực tế cho một port logic dựa trên health state + fallbackProfile.
 * - Port chính khỏe -> dùng chính nó (viaFallback=false).
 * - Port chính bị khóa/ban + có fallbackProfile hợp lệ, không bị tắt/khóa -> dùng fallback (viaFallback=true).
 */
function resolvePortTransport(primary, allProfiles, options) {
    const now = options?.now ?? Date.now();
    const base = {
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
    if (!exports.FALLBACK_TRANSPORT_TYPES.includes((fallback.type || 'oauth'))) {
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
