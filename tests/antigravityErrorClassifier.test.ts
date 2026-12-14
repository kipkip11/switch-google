import { classifyAntigravityError } from '../src/services/antigravityErrorClassifier';

describe('classifyAntigravityError', () => {
  test('classifies Google policy blocks as non-retryable policy blocks', () => {
    const samples = [
      '403 Forbidden: TOS_VIOLATION',
      '{"error":{"status":"VALIDATION_REQUIRED"}}',
      'This service has been disabled in this account for violating our Terms of Service.',
      'ACCOUNT_SUSPENDED',
      'Verify your account to continue.',
      'violation of Terms of Service'
    ];
    for (const msg of samples) {
      const res = classifyAntigravityError(403, msg);
      expect(res.type).toBe('policy');
      expect(res.isPolicyBlock).toBe(true);
      expect(res.retryable).toBe(false);
    }
  });

  test('classifies eligibility / subscription errors separately from policy blocks', () => {
    for (const msg of [
      '403 SUBSCRIPTION_REQUIRED',
      'PERMISSION_DENIED',
      'Account is not eligible for this feature',
      'Gemini is not available in your location',
      '403 Forbidden: generic eligibility error'
    ]) {
      const res = classifyAntigravityError(403, msg);
      expect(res.type).toBe('eligibility');
      expect(res.isPolicyBlock).toBe(false);
      expect(res.retryable).toBe(false);
    }
  });

  test('classifies quota, auth and network errors as retryable', () => {
    const quota = classifyAntigravityError(429, 'Too Many Requests');
    expect(quota.type).toBe('quota');
    expect(quota.retryable).toBe(true);
    expect(quota.isPolicyBlock).toBe(false);

    const quota2 = classifyAntigravityError(403, 'QUOTA_EXHAUSTED');
    expect(quota2.type).toBe('quota');

    for (const [status, msg] of [
      [401, 'UNAUTHENTICATED'],
      [401, 'ACCESS_TOKEN_EXPIRED'],
      [403, 'Request had insufficient authentication scopes.'],
      [200, 'HTTP 302 redirect — kiểm tra lại Cookie']
    ] as Array<[number, string]>) {
      const res = classifyAntigravityError(status, msg);
      expect(res.type).toBe('auth');
      expect(res.retryable).toBe(true);
      expect(res.isPolicyBlock).toBe(false);
    }

    const net = classifyAntigravityError(500, 'Internal Server Error');
    expect(net.type).toBe('network');
    expect(net.retryable).toBe(true);
  });

  test('policy keywords take precedence over status codes', () => {
    const res = classifyAntigravityError(429, 'TOS_VIOLATION');
    expect(res.type).toBe('policy');
    expect(res.isPolicyBlock).toBe(true);
  });
});
