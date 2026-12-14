/**
 * Bộ phân loại lỗi Antigravity/CloudCode dùng chung cho Rotator, API health-check và UI.
 * Mục tiêu: tách rõ "policy block" (khóa tài khoản do vi phạm ToS) khỏi quota/auth/mạng
 * để không retry vô ích và không tự mở khóa sai sau 24h.
 */
export type AntigravityBlockType = 'none' | 'policy' | 'eligibility' | 'quota' | 'auth' | 'network';

export interface AntigravityErrorClassification {
  type: AntigravityBlockType;
  /** true nếu có thể thử lại sau cooldown; false nếu lỗi cố định (policy/eligibility). */
  retryable: boolean;
  /** true nếu là policy block (TOS_VIOLATION / service disabled...). */
  isPolicyBlock: boolean;
  reason: string;
}

export function classifyAntigravityError(status?: number, rawMessage?: string): AntigravityErrorClassification {
  const reason = String(rawMessage || '').trim();
  const lower = reason.toLowerCase();

  const policyKeywords = [
    'tos_violation',
    'validation_required',
    'terms of service',
    'account_suspended',
    'this service has been disabled in this account',
    'service has been disabled',
    'account has been disabled',
    'verify your account',
    'violation of terms of service',
    'violation of terms'
  ];
  if (policyKeywords.some((k) => lower.includes(k))) {
    return { type: 'policy', retryable: false, isPolicyBlock: true, reason };
  }

  if (lower.includes('insufficient authentication scopes')) {
    return { type: 'auth', retryable: true, isPolicyBlock: false, reason };
  }

  const eligibilityKeywords = [
    'subscription_required',
    'permission_denied',
    'not eligible',
    'not available in your location',
    'not currently available in your location',
    'not available in your country'
  ];
  if (eligibilityKeywords.some((k) => lower.includes(k))) {
    return { type: 'eligibility', retryable: false, isPolicyBlock: false, reason };
  }

  if (
    status === 429 ||
    lower.includes('quota_exhausted') ||
    lower.includes('quota reached') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  ) {
    return { type: 'quota', retryable: true, isPolicyBlock: false, reason };
  }

  if (
    status === 401 ||
    lower.includes('unauthenticated') ||
    lower.includes('access_token_expired') ||
    lower.includes('invalid_grant') ||
    lower.includes('http 302') ||
    lower.includes('kiểm tra lại cookie')
  ) {
    return { type: 'auth', retryable: true, isPolicyBlock: false, reason };
  }

  if (status === 403) {
    return { type: 'eligibility', retryable: false, isPolicyBlock: false, reason };
  }

  return { type: 'network', retryable: true, isPolicyBlock: false, reason };
}
