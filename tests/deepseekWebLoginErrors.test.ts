import {
  mapDeepSeekWebLoginError,
  DEEPSEEK_LOGIN_CANCELLED_CODE,
  DEEPSEEK_LOGIN_TIMEOUT_CODE
} from '../src/server/deepseekLoginErrors';

describe('mapDeepSeekWebLoginError', () => {
  it('ánh xạ người dùng chủ động hủy sang 409 thay vì 500', () => {
    const mapped = mapDeepSeekWebLoginError('Người dùng chủ động hủy phiên đăng nhập DeepSeek Web.');
    expect(mapped.status).toBe(409);
    expect(mapped.body.code).toBe(DEEPSEEK_LOGIN_CANCELLED_CODE);
    expect(mapped.body.error).toContain('hủy phiên');
  });

  it('ánh xạ câu hủy phiên mặc định của automator sang 409', () => {
    const mapped = mapDeepSeekWebLoginError('Phiên đăng nhập đã bị hủy.');
    expect(mapped.status).toBe(409);
    expect(mapped.body.code).toBe(DEEPSEEK_LOGIN_CANCELLED_CODE);
  });

  it('ánh xạ dọn phiên cũ sang 409', () => {
    const mapped = mapDeepSeekWebLoginError('Đã hủy phiên đăng nhập cũ để khởi chạy phiên mới.');
    expect(mapped.status).toBe(409);
    expect(mapped.body.code).toBe(DEEPSEEK_LOGIN_CANCELLED_CODE);
  });

  it('ánh xạ hết thời gian chờ đăng nhập sang 408', () => {
    const mapped = mapDeepSeekWebLoginError(
      'Hết thời gian chờ đăng nhập DeepSeek Web. Hãy đăng nhập tại chat.deepseek.com trong cửa sổ Chrome vừa mở rồi thử lại.'
    );
    expect(mapped.status).toBe(408);
    expect(mapped.body.code).toBe(DEEPSEEK_LOGIN_TIMEOUT_CODE);
  });

  it('KHÔNG coi lỗi kết nối CDP là 408 (đây là lỗi máy chủ thật)', () => {
    const mapped = mapDeepSeekWebLoginError('Không thể kết nối Chrome DevTools Protocol (quá thời gian chờ 15s).');
    expect(mapped.status).toBe(500);
    expect(mapped.body.code).toBeUndefined();
  });

  it('KHÔNG coi thông báo đang có phiên khác là 409 do hủy', () => {
    const mapped = mapDeepSeekWebLoginError(
      'Đang có một tiến trình đăng nhập Web Mode khác đang mở. Vui lòng hoàn tất hoặc bấm "Hủy & Mở Lại".'
    );
    expect(mapped.status).toBe(500);
    expect(mapped.body.code).toBeUndefined();
  });

  it('giữ nguyên message gốc và fallback khi message rỗng', () => {
    expect(mapDeepSeekWebLoginError('Lỗi lạ từ Chrome').body.error).toBe('Lỗi lạ từ Chrome');
    const fallback = mapDeepSeekWebLoginError(undefined);
    expect(fallback.status).toBe(500);
    expect(fallback.body.error).toBe('Lỗi đăng nhập DeepSeek Web.');
  });
});
