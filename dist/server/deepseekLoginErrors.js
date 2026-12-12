"use strict";
/**
 * Ánh xạ lỗi đăng nhập DeepSeek Web sang mã HTTP đúng ngữ nghĩa.
 *
 * - Hết thời gian chờ  → 408 (client dừng, không phải lỗi máy chủ)
 * - Người dùng hủy     → 409 (xung đột trạng thái, không phải lỗi máy chủ)
 * - Còn lại            → 500
 *
 * Trước đây mọi trường hợp đều trả 500, khiến UI hiển thị "lỗi máy chủ" và
 * client tự động retry dù người dùng chủ động hủy phiên.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEEPSEEK_LOGIN_CANCELLED_CODE = exports.DEEPSEEK_LOGIN_TIMEOUT_CODE = void 0;
exports.mapDeepSeekWebLoginError = mapDeepSeekWebLoginError;
exports.DEEPSEEK_LOGIN_TIMEOUT_CODE = 'deepseek_web_login_timeout';
exports.DEEPSEEK_LOGIN_CANCELLED_CODE = 'deepseek_web_login_cancelled';
// CHỈ khớp đúng câu hết hạn của webAuthAutomator. KHÔNG khớp "quá thời gian chờ"
// vì câu đó là lỗi kết nối Chrome DevTools thật (phải trả 500).
const TIMEOUT_PATTERN = /hết thời gian chờ/i;
const CANCEL_PATTERN = /hủy phiên|chủ động hủy|đã hủy|bị hủy|cancel|abort/i;
function mapDeepSeekWebLoginError(rawMessage) {
    const message = String(rawMessage ?? '').trim() || 'Lỗi đăng nhập DeepSeek Web.';
    if (TIMEOUT_PATTERN.test(message)) {
        return { status: 408, body: { error: message, code: exports.DEEPSEEK_LOGIN_TIMEOUT_CODE } };
    }
    if (CANCEL_PATTERN.test(message)) {
        return { status: 409, body: { error: message, code: exports.DEEPSEEK_LOGIN_CANCELLED_CODE } };
    }
    return { status: 500, body: { error: message } };
}
