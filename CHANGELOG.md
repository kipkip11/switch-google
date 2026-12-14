# Nhật Ký Thay Đổi (Changelog)

Tất cả các thay đổi đáng chú ý của dự án **Switch-Google** sẽ được ghi chép chi tiết tại file này.
Định dạng dựa trên [Keep a Changelog](https://keepachangelog.com/vi/1.0.0/) và tuân thủ [Semantic Versioning](https://semver.org/).

---

## [1.6.0] - 2026-12-14

### ✨ Tính Năng Mới (Features)
- **Phân loại lỗi Antigravity tập trung (`antigravityErrorClassifier`)**: gom toàn bộ logic nhận diện lỗi policy (`TOS_VIOLATION`, `VALIDATION_REQUIRED`, service disabled, `ACCOUNT_SUSPENDED`, verify account), eligibility (`PERMISSION_DENIED`, `SUBSCRIPTION_REQUIRED`, not eligible, location), quota (429), auth (401, insufficient scopes, 302 cookie) và network về một nơi duy nhất; `WebAuthAutomator`, `AccountRotator` và API check-antigravity đều dùng chung classifier này.
- **Block policy không còn tự mở khóa sau 24h**: `blockType: 'policy' | 'time'`; block policy chỉ được gỡ khi `unbanAccount`, khi probe sức khỏe thành công hoặc khi chuyển transport. Block theo thời gian vẫn tự hết hạn như cũ.
- **PortHealth + transport dự phòng tự động (Stage 2)**:
  - Mỗi port lưu `blockReason`, `blockedAt`, `appealSubmittedAt`, `nextProbeAt`, `probeCount`, `fallbackProfile`.
  - Probe nền mỗi 5 phút cho port bị block policy đến hạn, backoff 6h → 24h → 72h → 7 ngày; probe OK tự `unbanAccount`.
  - `resolvePortTransport()` tự định tuyến request qua profile dự phòng (`api_key` / `web_session` / `oauth` / `token`) mà vẫn giữ nguyên tên port logic; failover trong `executeWithFailover` tự thử lại qua fallback 1 lần/port khi gặp policy block.
  - UI Port Inspector: panel "🩺 Sức khỏe & Transport dự phòng" (lý do/thời điểm block, hạn probe kế tiếp, thời điểm gửi kháng nghị, dropdown chọn fallback, nút Kiểm tra lại / Đã gửi kháng nghị / Phục hồi Web Mode nền); port đang chạy qua fallback hiển thị badge cảnh báo.
  - API mới: `POST /api/profiles/:profile/fallback|appeal|recover`, `GET /api/profiles/:profile/health`.
- **`fixedFallbackPolicy` (`strict` | `resilient`) trong `RotationConfig`**: `strict` (mặc định) khóa cứng port cố định, `resilient` cho phép rơi sang port khả dụng tiếp theo khi port ghim bị block; áp dụng thống nhất cho `AccountRotator`, `agyAcpPool` và UI Switch.
- **Giữ lại OAuth gốc khi nâng cấp Web Mode**: `originalType`/`originalTokens` được bảo toàn; thêm `POST /api/profiles/:profile/restore-oauth` và nút khôi phục OAuth trên UI; `auto-heal` và CLI `upgrade-web` nay gỡ block đúng cách và bao phủ cả profile type `token`.

### 🐛 Sửa Lỗi (Bug Fixes)
- **Fallback `agy --print` không chạy được với `agy` ≥ 1.5**:
  - `--print` nay nhận prompt làm giá trị cờ nên thứ tự `--print --output-format ...` bị hiểu nhầm (`--print took "--output-format" as its prompt`, exit 2). Đã chuyển sang `--print=<prompt>` đặt sau các cờ `--output-format` / `--model` / `--effort`, bỏ ghi prompt vào stdin.
  - `parseAgyStreamJsonLine` bổ sung parse schema NDJSON mới của `agy` 1.5 (`event: step_update` với `text_delta` khi `state: ACTIVE`; `event: result` dạng object `{status, response, usage}`), vẫn tương thích schema cũ; phát hiện `status` lỗi để báo lỗi thay vì trả text rỗng.
- **Fixed mode rò rỉ fallback**: chặn cascading fallback khi đang ở fixed strict; lọc port external bị disabled (không phân biệt hoa thường); port ACP bị ghim mà bị ban trả 403 thay vì gọi tiếp.
- **`pinFixedPort` báo thành công giả** khi lưu cấu hình thất bại; `saveRotationConfig`/`selectStrategyMode` trả về kết quả lưu thực tế.

### ✅ Kiểm Thử
- `npm run type-check`: sạch; `npm run build`: OK.
- `npm test`: **25 suites / 216 tests PASS** (thêm mới `tests/antigravityErrorClassifier.test.ts`, `tests/portHealth.test.ts`; mở rộng `tests/rotator.test.ts`, `tests/agyCliProvider.test.ts`, cập nhật `tests/webAuthAutomator.test.ts`).
- Kiểm chứng live 20/20 model Antigravity ACP hoạt động bình thường (`gemini-4-neon/carbon/hydrogen`, `gemini-pro-orchestrator*`, `claude-opus-5-5-*`, `claude-sonnet-5-5-*`), và `runAgyCliCompletion` chạy thật với `agy` 1.5.30 trả text + usage đúng.

---

## [1.5.1] - 2026-12-12

### 🐛 Sửa Lỗi (Bug Fixes)
- **DeepSeek Web: đăng nhập Web Mode luôn báo lỗi `auth` ngay lập tức (không dùng được)**:
  - Nguyên nhân gốc: khi mở `chat.deepseek.com` cho khách, DeepSeek tự tạo `ds_session_id` + `userToken` dạng wrapper `{"value":null,"__version":"0"}` sau ~2-3 giây. Cổng kiểm tra cũ chỉ cần "có cookie + có token" nên tưởng đã đăng nhập xong, lấy token `null` đó đi xác thực và nhận `INVALID_TOKEN` → API trả 400 ngay, không chờ người dùng đăng nhập.
  - `unwrapDeepSeekUserToken()`: wrapper JSON không có `value` dùng được nay trả chuỗi rỗng thay vì trả nguyên chuỗi JSON (chặn mọi biến thể token khách).
  - Script trích xuất token trong Chrome: tự unwrap `{"value": ...}` ngay tại trang, token khách trả về rỗng.
  - Cổng hoàn tất trong `autoCaptureDeepSeekWebSession()`: yêu cầu token thật (độ dài ≥ 40) **và** xác thực online với DeepSeek (tối đa mỗi 15 giây/lần) trước khi kết thúc; nếu chưa đăng nhập thì tiếp tục chờ hết cửa sổ 180 giây và trả thông điệp "Hết thời gian chờ đăng nhập" thay vì lỗi xác thực mơ hồ.
  - UI: thông điệp trạng thái nêu rõ cửa sổ chờ tối đa 3 phút.
- **Daemon phục vụ UI bị "chết" trên cổng 1909 sau khi cập nhật CI/CD**: LaunchAgent `com.switchgoogle.daemon` rơi vào trạng thái crash-loop vì cổng bị tiến trình cũ giữ; nay dịch vụ được `launchctl kickstart -k` để nạp lại bản build mới (API DeepSeek Web hết 404).

### 🐛 Sửa Lỗi Phát Hiện Khi Test Lại (DeepSeek Web Streaming)
- **Token usage luôn bị ước lượng sai (`estimated: true`)**: DeepSeek gửi event usage với `p="accumulated_token_usage"` / `p="prompt_token_usage"` (path tương đối) nên giá trị được ghi vào gốc `state.data` thay vì `state.data.response`; parser chỉ đọc `response/*` nên mất token usage. Nay đọc cả hai vị trí.
- **Mất usage khi `status: FINISHED` đến trước event usage**: vòng đọc SSE thoát ngay khi thấy finished nên bỏ luôn các event cuối. Nay đọc nốt phần đuôi với grace 2.5 giây (cả nhánh `getReader` lẫn nhánh async-iterator) để không treo stream.
- Thêm test hồi quy: SSE có `FINISHED` trước usage vẫn phải trả `promptTokens=9, completionTokens=5, estimated=false`.

### ✅ Kiểm Thử
- `npx tsc -p tsconfig.json --noEmit`: sạch.
- `npm test`: **177/177** test PASS (cập nhật ca kiểm thử `unwrapDeepSeekUserToken` theo ngữ nghĩa "token khách = rỗng").
- Kiểm chứng thực tế: capture mới chờ đúng 14/14 giây rồi báo `Hết thời gian chờ đăng nhập DeepSeek Web` (trước khi sửa: chết sau 2-4 giây với `INVALID_TOKEN`).

---

## [1.5.0] - 2026-12-12

### 🚀 Tính Năng Mới (Features)
- **DeepSeek Web Provider (Đăng nhập Web, Không Cần API Key)**:
  - Thêm loại profile `deepseek_web_session`: đăng nhập trực tiếp `chat.deepseek.com` qua Chrome CDP Bridge, tự động thu `userToken` + cookie phiên và mã hóa AES-256-GCM như các profile khác.
  - **Tab "DeepSeek Web" mới** trong modal Add Provider của Dashboard: nhập tên cổng tùy chọn → bấm *Đăng Nhập DeepSeek Web* → cửa sổ Chrome mở ra để đăng nhập; API **tuyệt đối không nhận/không trả mật khẩu**.
  - Danh sách tài khoản hiển thị **masked** (`alive` / hết phiên), có nút kiểm tra phiên, đăng nhập bổ sung và xóa tài khoản.
  - Model id mới: `deepseek_web::default` (chat nhanh) và `deepseek_web::expert` (suy luận sâu, trả cả `reasoning_content`).
  - `/v1/models` chỉ expose `deepseek_web::*` khi đã có ít nhất 1 tài khoản web đăng nhập.
- **Không fallback chéo provider khi phiên hết hạn**: trả lỗi rõ ràng `401` *"DeepSeek Web session expired, re-login required"* (hoặc `503` khi bị WAF challenge) thay vì âm thầm rơi xuống OpenRouter/Meta/Google.
- **Tool Calling qua cầu ACP**: khi client gửi `tools`, prompt được dựng qua `buildAcpPromptBlocksFromOpenAIMessages` và bóc `tool_calls` chuẩn OpenAI (`finish_reason: "tool_calls"`); stream delta thô bị chặn để không lộ marker nội bộ ra client.
- **Usage Tracking theo tài khoản web**: ghi nhận prompt/completion token, latency, trạng thái vào Usage Tracker như các provider khác.

### 🛡️ Sửa Lỗi & Gia Cố (Fixes & Hardening)
- **Định tuyến model chặt**: `isDeepSeekWebModel()` bắt buộc tiền tố `deepseek_web::` — trước đó alias trần như `deepseek-chat` có thể bị DeepSeek Web "chiếm" mất của provider khác (lỗi do test phát hiện).
- **Dọn preset legacy**: `getProviders()` tự lọc bỏ preset API-key `deepseek_web` còn sót trong `settings` JSON cũ, tránh xung đột giữa 2 cơ chế.
- **Không rò rỉ bí mật**: cache key probe là hash (không chứa token/tên tài khoản); API chỉ trả descriptor masked.

### 🧪 Kiểm Thử
- Thêm `tests/deepseekWebClient.test.ts` (client + Keccak-256 thuần TS, không thêm dependency) và `tests/deepseekWebRouting.test.ts` (registry/model id/ánh xạ lỗi/không rò token).
- Toàn bộ suite: **20/20 test suites, 177/177 tests PASS**; `tsc --noEmit` và `npm run build` sạch.

---

## [1.3.1] - 2026-11-19

### 🚀 Tính Năng Mới (Features)
- **Tự Động Cập Nhật Ngầm Qua Bộ Lọc CI/CD (Zero-Touch Client Auto-Update)**:
  - Tích hợp `AutoUpdateWorker` chạy nền trong daemon trên các máy client, định kỳ kiểm tra phiên bản mới từ GitHub.
  - **Bộ lọc kiểm định CI/CD (Quality Gate Verification)**: Gọi GitHub Checks API xác thực trạng thái các bài kiểm thử (`Build, Lint & Unit Tests` trên ma trận Node.js 20, 22, 24).
  - Chỉ tự động tải và cập nhật khi toàn bộ pipeline CI/CD đạt trạng thái `status: completed` và `conclusion: success` 100%. Nếu bản cập nhật đang test dở hoặc bị lỗi, hệ thống sẽ bỏ qua để bảo vệ máy trạm.
  - **Graceful Self-Restart**: Tự động sao lưu database an toàn trước khi nâng cấp, tải code, build và khởi động lại server ngầm êm ái mà không gây xung đột socket/port.
  - **Quản lý linh hoạt trên Web Dashboard & CLI**:
    - Nút công tắc Bật/Tắt `Tự Động Cập Nhật (Auto-Update)` trực tiếp trên thanh Header của Dashboard.
    - Huy hiệu `CI: Verified ✅` hiển thị trực quan trạng thái kiểm định của bản cập nhật.
    - Lệnh CLI: `switch-google autoupdate [on|off|status]` và `switch-google daemon restart`.

---

## [1.3.0] - 2026-11-19

### 🚀 Tính Năng Mới (Features)
- **Gemini Web Mode 1-Click (Chrome CDP Bridge)**:
  - Tự động hóa đăng nhập Google và trích xuất session cookies (`__Secure-1PSID`, `__Secure-1PSIDTS`) trực tiếp qua Chrome DevTools Protocol (CDP) kết nối WebSocket nội bộ (`0 external dependency`).
  - Không cần người dùng phải mở DevTools (F12) copy cookie thủ công.
  - Vượt qua 100% rào cản chặn CloudCode/Antigravity API của Google đối với các tài khoản cá nhân.
- **Cơ Chế Tự Động Chữa Lành Ngầm (Zero-Touch Self-Healing)**:
  - Tự động nhận diện tài khoản bị Google chặn Antigravity (`403 PERMISSION_DENIED` do TOS hoặc SUBSCRIPTION_REQUIRED).
  - Tự động kích hoạt chuyển đổi sang Web Mode trong nền và tự gỡ chặn khi hoàn tất.
  - **Transparent Failover (0s downtime)**: Tự động chuyển tiếp câu hỏi sang các tài khoản khỏe mạnh trong pool, đảm bảo người dùng đang code trên Cursor / Cline / Hermes không bao giờ bị gián đoạn.
- **Bộ Lệnh CLI Mở Rộng**:
  - `switch-google login-web [tên_profile]`: Đăng nhập Google Web Mode tự động 1-click.
  - `switch-google upgrade-web <tên_profile>`: Chuyển đổi một tài khoản OAuth sang Web Mode.
  - `switch-google auto-heal`: Tự động rà soát và phục hồi toàn bộ tài khoản bị chặn sang Web Mode.
  - `switch-google list`: Hiển thị nhãn cảnh báo trực quan `⚠️ Bị chặn Antigravity (Cần Web Mode)`.
- **Giao Diện Web Dashboard**:
  - Bổ sung tab **⚡ Web Mode Tự Động** trong popup thêm cổng.
  - Thêm huy hiệu cảnh báo và nút bấm **⚡ Chuyển sang Web Mode** trực tiếp trên từng card cổng mạng RJ45 và sơ đồ mạng (Topology View).
  - Đèn LED trạng thái hiển thị động: `🔄 Đang tự chuyển Web Mode...`.
  - Hiển thị bảng lịch sử sử dụng token chi tiết và biểu đồ lưu lượng realtime.

### 🛡️ Cải Tiến & Độ Bền Dữ Liệu (Enhancements & Storage)
- **Hệ Thống Lưu Trữ SQLite Nhị Phân & Fallback**:
  - Lưu trữ cơ sở dữ liệu `switch_google.sqlite` hỗ trợ cả Node.js Native SQLite (`node:sqlite`) và `FallbackSqliteDb` tương thích 100% với Node.js 20.x, 22.x, 24+.
  - Cơ chế tự động phát hiện và migrate dữ liệu từ file JSON cũ sang SQLite nhị phân an toàn.
  - Tự động sao lưu dữ liệu (`.backup.sqlite`) trước mỗi lần update, chống mất mát tài khoản.
  - Cách ly hoàn toàn môi trường Unit Test sang thư mục tạm, bảo vệ 100% dữ liệu người dùng thật.
- **An Toàn Đa Luồng & Bộ Nhớ**:
  - Bổ sung Mutex `isWebLoginInProgress` chống race condition và ngăn chặn mở nhiều cửa sổ Chrome gây tràn RAM/CPU.
  - Vòng đời Sandbox: Tự động giải phóng tiến trình Chrome (`SIGTERM`) và dọn dẹp thư mục tạm trong khối `finally`.

### 🐛 Sửa Lỗi (Bug Fixes)
- Sửa lỗi PowerShell `install.ps1`:
  - Loại bỏ ký tự UTF-8 BOM gây lỗi parse lệnh `'#'`.
  - Sửa lỗi cú pháp biến chuỗi `$targetDir:` (`InvalidVariableReferenceWithDrive`).
  - Thêm cơ chế giải phóng tiến trình cũ và chống lỗi file lock (`The process cannot access the file because it is being used by another process`).
- Triệt tiêu hoàn toàn hiện tượng nháy cửa sổ đen CMD khi chạy daemon ngầm trên Windows.
- Khắc phục lỗi `Invalid API Key` trên `/v1/models` và bổ sung danh sách model tiêu chuẩn.

---

## [1.1.0] - 2026-10-18
- Bổ sung script cài đặt 1 chạm cho Windows PowerShell (`install.ps1`).
- Hỗ trợ chạy ngầm dưới dạng tiến trình Daemon (`switch-google daemon start`).
- Hỗ trợ tự động khởi động cùng máy tính trên Windows (Startup Folder) và macOS (Launchd plist).
- Tích hợp tính năng tự cập nhật bản mới từ GitHub (`switch-google update`).

---

## [1.0.0] - 2026-10-01
- Bản phát hành đầu tiên của Switch-Google.
- Hỗ trợ quản lý đa tài khoản Google OAuth2.
- Local token server cung cấp Access Token và OpenAI-compatible adapter (`/v1/chat/completions`).
- Cơ chế xoay vòng tải Round-Robin và Fallback.
- Web Dashboard trực quan mô phỏng Switch mạng RJ45.
