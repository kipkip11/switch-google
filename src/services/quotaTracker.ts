export interface AccountQuotaSnapshot {
  profile: string;
  email: string;
  remainingFraction: number; // 0.0 -> 1.0 (ví dụ 0.85 = còn 85%)
  resetTimeMs: number;       // Thời điểm reset quota kế tiếp
  isThrottled: boolean;      // Bị 429 hoặc rate limit
  lastCheckedAt: number;
}

export class QuotaTracker {
  private static instance: QuotaTracker;
  private quotas: Map<string, AccountQuotaSnapshot> = new Map();

  private constructor() {}

  public static getInstance(): QuotaTracker {
    if (!this.instance) {
      this.instance = new QuotaTracker();
    }
    return this.instance;
  }

  /**
   * Cập nhật thông tin Quota từ upstream headers hoặc response metadata
   */
  public updateQuota(
    profile: string,
    email: string,
    remainingFraction: number,
    resetTimeMs?: number
  ): void {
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
  public markThrottled(profile: string, cooldownSeconds = 60): void {
    const existing = this.quotas.get(profile);
    const resetTime = Date.now() + cooldownSeconds * 1000;
    if (existing) {
      existing.isThrottled = true;
      existing.remainingFraction = 0.0;
      existing.resetTimeMs = resetTime;
      existing.lastCheckedAt = Date.now();
    } else {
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
  public getQuota(profile: string): AccountQuotaSnapshot | undefined {
    const q = this.quotas.get(profile);
    if (!q) return undefined;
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
  public getHealthScore(profile: string): number {
    const q = this.getQuota(profile);
    if (!q) return 80; // Mặc định chưa có dữ liệu coi như bình thường (80 điểm)
    if (q.isThrottled && Date.now() < q.resetTimeMs) return 0;
    return Math.round(q.remainingFraction * 100);
  }

  /**
   * Xóa trạng thái throttle/cooldown cho một tài khoản (khi unban, xóa tài khoản hoặc clear cooldown)
   */
  public clearThrottled(profile: string): void {
    this.quotas.delete(profile);
  }

  /**
   * Xóa toàn bộ snapshot quota (dùng khi reset / test isolation)
   */
  public clearAll(): void {
    this.quotas.clear();
  }
}

export const quotaTracker = QuotaTracker.getInstance();
