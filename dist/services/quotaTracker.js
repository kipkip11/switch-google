"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.quotaTracker = exports.QuotaTracker = void 0;
class QuotaTracker {
    static instance;
    quotas = new Map();
    constructor() { }
    static getInstance() {
        if (!this.instance) {
            this.instance = new QuotaTracker();
        }
        return this.instance;
    }
    /**
     * Cập nhật thông tin Quota từ upstream headers hoặc response metadata
     */
    updateQuota(profile, email, remainingFraction, resetTimeMs) {
        const existing = this.quotas.get(profile) || {
            profile,
            email,
            remainingFraction: 1.0,
            resetTimeMs: 0,
            isThrottled: false,
            lastCheckedAt: Date.now()
        };
        existing.remainingFraction = Math.max(0, Math.min(1.0, remainingFraction));
        if (resetTimeMs) {
            existing.resetTimeMs = resetTimeMs;
        }
        existing.isThrottled = existing.remainingFraction <= 0.02;
        existing.lastCheckedAt = Date.now();
        this.quotas.set(profile, existing);
    }
    /**
     * Đánh dấu tài khoản vừa bị Rate Limit (429) kèm thời gian phục hồi dự kiến
     */
    markThrottled(profile, cooldownSeconds = 60) {
        const existing = this.quotas.get(profile);
        const resetTime = Date.now() + cooldownSeconds * 1000;
        if (existing) {
            existing.isThrottled = true;
            existing.remainingFraction = 0.0;
            existing.resetTimeMs = resetTime;
            existing.lastCheckedAt = Date.now();
        }
        else {
            this.quotas.set(profile, {
                profile,
                email: profile,
                remainingFraction: 0.0,
                resetTimeMs: resetTime,
                isThrottled: true,
                lastCheckedAt: Date.now()
            });
        }
    }
    /**
     * Lấy thông tin snapshot của tài khoản
     */
    getQuota(profile) {
        const q = this.quotas.get(profile);
        if (!q)
            return undefined;
        // Tự động hết hạn throttle nếu quá resetTimeMs
        if (q.isThrottled && q.resetTimeMs > 0 && Date.now() >= q.resetTimeMs) {
            q.isThrottled = false;
            q.remainingFraction = 0.5; // Giả định phục hồi một phần sau chu kỳ reset
        }
        return q;
    }
    /**
     * Tính điểm xếp hạng ưu tiên (Quota Health Score: 0 -> 100)
     * Tài khoản có điểm cao hơn sẽ được ưu tiên chọn phục vụ trước
     */
    getHealthScore(profile) {
        const q = this.getQuota(profile);
        if (!q)
            return 80; // Mặc định chưa có dữ liệu coi như bình thường (80 điểm)
        if (q.isThrottled && Date.now() < q.resetTimeMs)
            return 0;
        return Math.round(q.remainingFraction * 100);
    }
    /**
     * Xóa trạng thái throttle/cooldown cho một tài khoản (khi unban, xóa tài khoản hoặc clear cooldown)
     */
    clearThrottled(profile) {
        this.quotas.delete(profile);
    }
    /**
     * Xóa toàn bộ snapshot quota (dùng khi reset / test isolation)
     */
    clearAll() {
        this.quotas.clear();
    }
}
exports.QuotaTracker = QuotaTracker;
exports.quotaTracker = QuotaTracker.getInstance();
