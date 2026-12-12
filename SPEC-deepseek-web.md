# SPEC — DeepSeek Web Session (đăng nhập Web qua Chrome CDP, dùng quota web)

**Trạng thái:** AUTO_PASS_TOKEN (đã phê duyệt bởi @phan-bac sau phản biện)
**Điểm:** Feasibility 84/100, Data Safety 100/100, Backward Compatibility 92/100

## 1. Mục tiêu
Thêm tính năng **đăng nhập tài khoản DeepSeek Web** vào hệ thống `switch-google` theo đúng cơ chế Web Mode sẵn có (như Gemini Web): mở Chrome cô lập qua CDP, người dùng đăng nhập tay tại `chat.deepseek.com`, hệ thống tự bắt `localStorage.userToken` + cookie `ds_session_id`, lưu thành profile và dùng để gọi DeepSeek Web (quota web), expose model qua gateway `/v1` và ghi token telemetry.

**Không làm:** preset API Key `deepseek_web` trỏ `api.deepseek.com/v1` (sai hướng, đã có trong cây làm việc chưa commit — phải gỡ bỏ hoàn toàn). DeepSeek Official API key (`id=deepseek`) giữ nguyên độc lập.

## 2. Giao thức DeepSeek Web (đã kiểm chứng từ mã nguồn mở tương thích)
- Cần 2 mảnh xác thực: `localStorage.userToken` (bọc `{"value":"...","__version":"0"}` → unwrap) làm `Authorization: Bearer`, và bộ cookie `chat.deepseek.com` gồm `ds_session_id`.
- Flow mỗi completion:
  1. `POST /api/v0/chat_session/create` → `session_id`
  2. `POST /api/v0/chat/create_pow_challenge` body `{target_path:"/api/v0/chat/completion"}` → challenge `{salt, expire_at, challenge, difficulty, signature, algorithm:"DeepSeekHashV1"}`
  3. Giải PoW: tìm `w` trong `[0, difficulty]` sao cho `Keccak256(salt + "_" + expire_at + "_" + w)` (hex) == `challenge`. **Keccak-256 gốc (padding 0x01), KHÔNG phải SHA3-256 của Node (`crypto.createHash('sha3-256')` dùng padding 0x06 → sai).** Phải tự cài Keccak-f1600.
  4. Header `x-ds-pow-response` = base64(JSON `{algorithm, challenge, salt, answer:w, signature, target_path}`) — thứ tự key trong JSON và separators phải khớp mẫu nguồn mở.
  5. `POST /api/v0/chat/completion` body `{chat_session_id, parent_message_id, model_type, prompt, ref_file_ids:[], thinking_enabled, search_enabled, action:null, preempt:false}` kèm headers `Authorization`, `Cookie`, `x-client-platform: web`, `x-client-version: 2.0.0`, `x-client-locale`, `x-client-timezone-offset`.
  6. SSE: event `{p, o, v}` — `BATCH` lồng; fragment đầu `v.response.fragments[]` với `type: THINK|RESPONSE`; delta dạng `v:string` theo path `p` chứa `thinking`/`response/content`. `THINK`→reasoning, `RESPONSE`→content.
- Model map: `deepseek_web::default` → `model_type:"default"`, thinking mặc định tắt (bật nếu client yêu cầu qua extra), search bật; `deepseek_web::expert` → `model_type:"expert"`, thinking bật, search tắt (web không hỗ trợ expert+search); cũng chấp nhận alias `deepseek-chat`→default, `deepseek-reasoner`→expert.
- `chat.deepseek.com` trả 403 cho curl/script thô (CloudFront/WAF) → PoW giải bằng solver Keccak thuần trong Node (phương án B). Transport là `fetch` có timeout; nếu spike thực tế bị WAF chặn 403 trên completion thì mới xét phương án A (giải PoW trong trang CDP) — **không triển khai A trước khi có bằng chứng B thất bại**.

## 3. Kiến trúc & file thay đổi (Allowed Files Scope)
1. `src/services/deepseekWebClient.ts` (MỚI): Keccak-256 thuần, `solveDeepSeekPow`, `unwrapDeepSeekUserToken`, `parseDeepSeekSseChunk` (stateful, xử lý BATCH + snapshot + delta + content-only append patch), `buildDeepSeekHeaders`, `createDeepSeekWebSession`, `requestDeepSeekPowChallenge`, `probeDeepSeekWebSession`, `generateContentDeepSeekWeb` (non-stream + callback streaming), `parseDeepSeekWebModelSpec`, lỗi typed `DeepSeekWebAuthError` (401/403 → expired).
2. `src/services/webAuthAutomator.ts`: tham số hoá capture — thêm `autoCaptureDeepSeekWebSession(timeoutMs, accountKey, options)` tái dùng spawn/CDP/cleanup; bắt cookie domain `deepseek.com` + `ds_session_id`, đọc `localStorage.userToken` qua Runtime.evaluate; profileDir dùng bucket riêng `deepseek/<sha12(accountKey)>` qua helper `getDeepSeekAuthProfileDir`. **Không sửa hành vi `autoCaptureGeminiWebSession`.**
3. `src/auth/storage.ts`: `ProfileType` thêm `'deepseek_web_session'`; `GoogleProfile` giữ `cookies` + `tokens.access_token` = userToken.
4. `src/profiles/manager.ts`:
   - `addDeepSeekWebSessionProfile(name, {userToken, cookies, email})` — lưu type mới, `planTier:'DeepSeek Web'`.
   - `listDeepSeekWebDescriptors()` + `getDeepSeekWebAccounts()` (masked, không lộ token/cookie).
   - `getTokenForProfile`: nhánh `deepseek_web_session` đặt **trước** nhánh `web_session`/`prof.cookies` (nếu không token bị nhầm thành cookie Google).
   - `listProfiles`: type mới không tính expired theo `expiry_date`.
5. `src/storage/sqliteStorage.ts`: không cần migration (cột `type TEXT`, `cookies TEXT`, `tokens_json` đã có); chỉ đảm bảo round-trip `type='deepseek_web_session'`.
6. `src/server/api.ts`:
   - Routes: `GET /api/providers/deepseek-web/status`, `POST /api/providers/deepseek-web/login`, `POST /api/providers/deepseek-web/cancel`, `POST /api/providers/deepseek-web/test`, `DELETE /api/providers/deepseek-web/accounts/:name`, `GET /api/providers/deepseek-web/accounts`.
   - `diagnoseComboModel`: nhận diện `deepseek_web::*` (route `deepseek_web`, ready khi có ≥1 account), đặt trước nhánh external-provider.
   - `GET /api/models/available`: thêm field `deepseekWeb` = danh sách `deepseek_web::default|expert` **chỉ khi có account còn sống** (probe cache; không probe mạng đồng bộ trong request list — dùng trạng thái đã lưu/lần probe gần nhất).
   - LOGIN body: `{name?, forceRestart?}` — **tuyệt đối không nhận/trả password**. Sau capture thành công: probe PoW challenge thật; nếu 401/403 → không lưu, trả lỗi rõ. Lưu profile bằng `addDeepSeekWebSessionProfile`.
7. `src/server/openaiAdapter.ts`:
   - `GET /v1/models`: thêm `deepseek_web::default`, `deepseek_web::expert` **chỉ khi có account** còn sống (dùng cache probe, không gọi mạng).
   - `POST /v1/chat/completions`: chặn `deepseek_web::*` **trước** External Provider và trước mọi fallback Google (theo lối `agy::*`); **không** rơi xuống OpenRouter/Meta/Google khi session hết hạn — trả lỗi `401`/`503` rõ ràng "DeepSeek Web session expired, re-login required".
   - Stream: phát SSE OpenAI chunks (`reasoning_content` cho THINK, `content` cho RESPONSE), hỗ trợ tool-bridge prompt như ACP (`buildAcpPromptBlocksFromOpenAIMessages` + `parseAcpToolCallsFromText`) khi client gửi `tools`.
   - Ghi `usageTracker.record` với token ước lượng `ceil(chars/4)` như Gemini Web; `X-Route-Mode: deepseek-web`.
   - Dedup candidates: coi `deepseek_web::*` là nhóm riêng, không gộp chung với external.
   - Probe cache dùng chung với api.ts (module-level trong deepseekWebClient: cache kết quả probe theo profile+token hash, TTL 5 phút; auth error → xoá cache ngay).
8. `src/services/externalProviders.ts`: **gỡ preset `deepseek_web`** khỏi `DEFAULT_PROVIDERS`. Lưu ý `getProviders()` merge cứng theo `DEFAULT_PROVIDERS` — preset đã lưu trong SQLite của máy người dùng sẽ vẫn còn trong settings JSON; xử lý bằng cách **lọc bỏ id `deepseek_web` trong `getProviders()`** (defensive filter) để không bao giờ expose lại.
9. `public/index.html` + `public/js/providers-view.js`: nút mới "🔑 Đăng Nhập DeepSeek Web" mở panel đăng nhập (trạng thái phiên realtime, nút Huỷ/Mở Lại, Kiểm Tra, Xoá tài khoản); **gỡ** nút preset API-key cũ và biến `__sgDeepSeekPreset`/`openDeepSeekWebModal` cũ; card DeepSeek Web hiện accounts (masked) + models `deepseek_web::default|expert`.
10. `tests/deepseekWebClient.test.ts` (MỚI): Keccak test vectors (rỗng, "abc"), PoW solve với challenge tự tạo, unwrap token (cả dạng bọc JSON lẫn trần), SSE parser (snapshot, BATCH, delta, append patch, THINK-only promotion), parse model spec.
11. `tests/deepseekWebRouting.test.ts` (MỚI): diagnose `deepseek_web::*` ready/not-ready; getProviders lọc `deepseek_web`; profile round-trip type mới qua storage tạm; getTokenForProfile trả đúng type.

## 4. Tiêu chí nghiệm thu máy (MACHINE_ACCEPTANCE_CRITERIA)
- MAC-01: `npm run type-check` PASS.
- MAC-02: `npm test` PASS toàn bộ (gồm 2 file test mới), không regression.
- MAC-03: Keccak-256 khớp test vector chuẩn (`""` → `c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470`; `"abc"` → `4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45`) và PoW solver tìm đúng `w` trên challenge tự tạo.
- MAC-04: SSE parser tái tạo đúng `content`/`thinking` từ fixture gồm snapshot + BATCH + delta + append.
- MAC-05: `grep -rn "id: 'deepseek_web'" src/` rỗng; `getProviders()` không bao giờ trả provider id `deepseek_web` kể cả khi settings JSON cũ còn preset.
- MAC-06: Server chạy thật: `GET /v1/models` **không** chứa `deepseek_web::*` khi chưa có account; sau khi lưu account (qua spike đăng nhập thật hoặc seed test có probe-inject) thì chứa đúng 2 model.
- MAC-07: Gọi `deepseek_web::default` khi session hết hạn/không có account → HTTP 401/503 với thông báo re-login, **không** trả nội dung từ provider khác (kiểm chứng bằng `model`/`provider` trong response và log route).
- MAC-08: Spike đăng nhập thật: mở Chrome CDP tới `chat.deepseek.com`, bắt được token+`ds_session_id`, probe PoW challenge trả 200, gửi 1 completion thật và nhận đúng nội dung từ DeepSeek. Nếu bị captcha/WAF chặn → **dừng thi công phần login**, báo cáo nguyên nhân bằng chứng cụ thể, không đoán mò.
- MAC-09: Không log token/cookie ở bất kỳ đâu (grep log lines); API accounts trả về masked (chỉ ` hasToken/hasCookie: boolean` + fingerprint ngắn).
- MAC-10: Gemini Web Mode & External Provider khác **không đổi hành vi** (test cũ PASS, diff không chạm logic Gemini capture).

## 5. Ngoài phạm vi
- Không can thiệp Fast-Pipe Direct Link (Port 443) của Antigravity IDE.
- Không RTK Token Saver / không nén prompt. Prompt gửi DeepSeek giữ nguyên nội dung (chỉ đóng gói dạng text + tool-bridge như ACP khi có tools).
- Không tự động nhập mật khẩu thay người dùng.
- Không upload file lên DeepSeek Web trong đợt này.

## 6. Thứ tự thi công
1. `deepseekWebClient.ts` + unit test (Keccak/PoW/SSE/token unwrap) → chạy test xanh.
2. Storage type + manager (add/list/getTokenForProfile) + test round-trip.
3. Automator DeepSeek capture (chỉ thêm, không sửa Gemini path).
4. API routes + diagnose + models/available.
5. Router gateway (`/v1/models`, `/v1/chat/completions` deepseek_web branch, stream + tool bridge, usage).
6. Gỡ preset `deepseek_web` (+ defensive filter) + UI nút đăng nhập.
7. Build + full test; restart daemon; smoke test không-account (MAC-06/07); spike đăng nhập thật (MAC-08) — bước này cần người dùng nhập tài khoản trong cửa sổ Chrome bật lên.
