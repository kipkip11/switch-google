# SPECIFICATION: Sửa lỗi Antigravity IDE Direct Link (Zero-Translation Fast-Pipe)

## 1. TỔNG QUAN VẤN ĐỀ & MỤC TIÊU (OVERVIEW & OBJECTIVE)
Khi bật tính năng **Antigravity IDE Direct Link (Zero-Translation Fast-Pipe)** trong `switch-google`, Antigravity IDE lập tức báo lỗi và không thể sử dụng hay đăng nhập bất kỳ tài khoản nào.
Nguyên nhân gốc rễ:
1. **Lệch Root CA**: Go runtime (`crypto/x509`) từ chối TLS handshake do Root CA trên disk (`~/.config/switch-google/mitm/rootCA.crt`) bị tái tạo ngầm nhưng System Keychain vẫn lưu cert cũ.
2. **Xung đột cấu trúc payload & Host header**: `handleFastPipe()` trong `mitmServer.ts` đối xử tất cả các request (`loadCodeAssist`, `fetchUserInfo`, `fetchAvailableModels`, etc.) như request chat AI:
   - Tự ý chèn trường `"model"` vào body -> Google CloudCode trả `400 INVALID_ARGUMENT (Unknown name "model")`.
   - Hardcode `targetHost` và `Host` header thành `daily-cloudcode-pa.googleapis.com` trong khi IDE gọi `cloudcode-pa.googleapis.com`.
3. **Identity Collision (Tráo nhầm token)**: Đảo token xoay tua ngẫu nhiên vào request xác thực phiên khiến IDE bị lệch session và rơi vào vòng lặp login/logout vô tận.
4. **Error Schema phi tiêu chuẩn**: Trả format lỗi tuỳ biến khiến Go gRPC/Protobuf client của IDE crash decode.

**Mục tiêu**:
Tái thiết kế `mitmServer.ts` và `certManager.ts` để phân tách rõ ràng 2 pipeline request, đảm bảo 100% tính tương thích cho cả Auth/Management và AI Generation, đồng thời đồng bộ toàn vẹn chứng chỉ TLS.

---

## 2. PHẠM VI THAY ĐỔI (ALLOWED FILES SCOPE)
Chỉ cho phép can thiệp vào các tệp sau:
- `src/mitm/mitmServer.ts`: Phân luồng Dispatcher (Pipeline A vs Pipeline B), dynamic upstream host, chuẩn hoá Google RPC error format.
- `src/mitm/certManager.ts`: Cải tiến kiểm tra đồng bộ fingerprint SHA256 giữa file CRT và Keychain, hỗ trợ command sync cert tin cậy.
- `src/server/api.ts`: Bổ sung cờ `certMismatch`, thông báo trạng thái đồng bộ cert trong `/api/mitm/status` để Web UI cảnh báo người dùng.
- `public/js/management-view.js`: Hiển thị cảnh báo trực quan khi phát hiện cert mismatch và nút "Đồng bộ Root CA".

---

## 3. THIẾT KẾ KIẾN TRÚC CHI TIẾT (TECHNICAL ARCHITECTURE)

### 3.1. Request Dispatcher Engine (Phân tách 2 Pipeline)
Mỗi request đi vào `handleFastPipe(req, res)` sẽ được phân loại dựa trên URL path:

```ts
const MANAGEMENT_ENDPOINTS = [
  '/v1internal:loadCodeAssist',
  '/v1internal:fetchUserInfo',
  '/v1internal:fetchAvailableModels',
  '/v1internal:listExperiments',
  '/v1internal:retrieveUserQuota',
  '/v1internal:recordFeedback'
];
```

#### Pipeline A: Passthrough Management & Auth Pipeline
- **Điều kiện**: `req.url` khớp hoặc chứa các endpoint management/auth hoặc không chứa `streamGenerateContent`/`generateContent`.
- **Nguyên tắc can thiệp**:
  1. **Body**: Giữ nguyên 100% raw buffer, tuyệt đối KHÔNG parse sửa JSON, KHÔNG chèn trường `model`.
  2. **Upstream Host**: Lấy động từ `req.headers.host` hoặc fallback theo domain URL (hỗ trợ cả `cloudcode-pa.googleapis.com` và `daily-cloudcode-pa.googleapis.com`).
  3. **Identity Preservation & Token Type Guard**:
     - Kiểm tra nếu Active Profile là loại `oauth` hoặc `token` (và `!isBlockedAntigravity`) thì sử dụng token của Active Profile.
     - Nếu Active Profile là `web_session`, `api_key` hoặc không hợp lệ, fallback cố định sang tài khoản `oauth`/`token` hợp lệ đầu tiên trong pool.
     - **Chốt chặn an toàn**: Nếu pool rỗng hoặc không có profile `oauth`/`token` nào khả dụng, **bảo toàn nguyên vẹn header `req.headers['authorization']` gốc từ Antigravity IDE gửi lên**, đảm bảo IDE không bao giờ bị mất xác thực.
  4. **Direct Proxying**: Stream trực tiếp request và response với Google mà không ghi nhận token usage/telemetry của LLM. Sử dụng shared `upstreamAgent` (`keepAlive: true, maxSockets: 50`) ở cấp độ class.

#### Pipeline B: AI Generation Fast-Pipe Pipeline
- **Điều kiện**: `req.url` chứa `streamGenerateContent` hoặc `generateContent`.
- **Nguyên tắc can thiệp**:
  1. Chỉ áp dụng `SmartRouter`, model fallback candidates và chèn `model: targetModel` cho pipeline này.
  2. Sử dụng `rotator.executeWithFailover()` để cân bằng tải và tự động failover quota qua pool tài khoản.
  3. Ghi nhận token telemetry (`usageTracker.record()`) và cập nhật health score.

### 3.2. Dynamic Host & Upstream SNI Resolution
Thay vì hardcode:
```ts
const rawHost = (req.headers.host || 'cloudcode-pa.googleapis.com').split(':')[0];
const targetHost = (rawHost === 'daily-cloudcode-pa.googleapis.com') 
  ? 'daily-cloudcode-pa.googleapis.com' 
  : 'cloudcode-pa.googleapis.com';
```
Upstream headers:
```ts
upstreamHeaders['host'] = targetHost;
```
Bảo toàn tính toàn vẹn của SNI và HTTP Host header cho Google API Gateway.

### 3.3. Google RPC Error Formatter
Khi gặp lỗi upstream hoặc failover cạn kiệt, response phải tuân theo cấu trúc Google RPC Status:
```ts
function formatGoogleRpcError(statusCode: number, message: string, statusText = 'INTERNAL'): string {
  return JSON.stringify({
    error: {
      code: statusCode,
      message: message,
      status: statusText,
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
          reason: 'SWITCH_GOOGLE_MITM_ERROR',
          domain: 'switch-google.local'
        }
      ]
    }
  });
}
```

### 3.4. Keychain SHA256 Fingerprint Verifier & Auto-Sync
Trong `CertManager`:
- Viết hàm `checkKeychainSyncStatus()`:
  - Lấy SHA-256 fingerprint của cert trên đĩa: `~/.config/switch-google/mitm/rootCA.crt`.
  - Lấy SHA-256 fingerprint của certificate có Common Name `"Switch Google Root CA"` trong `/Library/Keychains/System.keychain`.
  - So sánh: Nếu không tồn tại hoặc fingerprint không trùng nhau -> `synced: false`.
- Trong `api.ts`: Bổ sung `certSynced: boolean` vào payload trả về của `/api/mitm/status`.
- Không tự ý regenerate CA nếu CA hiện tại trên đĩa đã hợp lệ. Nếu bắt buộc phải regenerate (do cert cũ hỏng), lập tức ghi cờ cảnh báo yêu cầu user sync lại keychain.

### 3.5. Antigravity IDE Process CA Bundle Injection & Keychain OAuth Session Auto-Heal
Do Antigravity IDE Extension Host (`extension.js`) luôn ép biến môi trường `SSL_CERT_FILE=/etc/ssl/cert.pem` và đọc setting `antigravity.caCertificates` để truyền vào `AGY_CA_CERT` / `AGY_LLM_GATEWAY_CA_CERT` của tiến trình `/Users/hoangquoc/.gemini/bin/agy`:
1. **Tạo `combined-ca-bundle.pem` (`src/mitm/certManager.ts`)**:
   - Gộp `/etc/ssl/cert.pem` + `~/.config/switch-google/mitm/rootCA.crt` thành `~/.config/switch-google/mitm/combined-ca-bundle.pem` (`mode: 0o644`).
2. **Non-Destructive Merge vào `Antigravity IDE/User/settings.json` (`CertManager.injectAntigravityIdeSettings()`)**:
   - Bảo toàn 100% các key hiện hữu trong `~/Library/Application Support/Antigravity IDE/User/settings.json`, cập nhật:
     + `"antigravity.caCertificates": "<path_to_combined-ca-bundle.pem>"`
     + `"geminicodeassist.agent.additionalTrustedCertificates": "<path_to_combined-ca-bundle.pem>"`
     + `"http.proxyStrictSSL": false`
3. **Bổ sung Idempotent `Switch Google Root CA` vào `/etc/ssl/cert.pem`**:
   - Nếu `/etc/ssl/cert.pem` chưa chứa chứng chỉ hiện tại, nối block PEM kèm marker `# BEGIN SWITCH-GOOGLE ROOT CA` ... `# END SWITCH-GOOGLE ROOT CA` để mọi `http.DefaultTransport` trong Go đọc `SSL_CERT_FILE=/etc/ssl/cert.pem` đều tin cậy tuyệt đối.
4. **Đồng bộ 2 chiều OAuth Session vào macOS Keychain & Windows Credential Manager (`src/profiles/manager.ts`)**:
   - Bổ sung `exportActiveSessionToAntigravityKeychain()` ghi token của tài khoản `oauth`/`token` active theo định dạng `go-keyring-base64:` vào `account="antigravity"`, `service="gemini"` (trên macOS qua `security` và trên Windows qua PowerShell `Advapi32.dll` `CredWriteW` với `TargetName = "gemini:antigravity"`).

### 3.6. Tương Thích Toàn Diện Cho Môi Trường Windows (`win32`)
1. **Fallback `tls.rootCertificates` trong `ensureCombinedCaBundle()` (`src/mitm/certManager.ts`)**:
   - Khi chạy trên Windows (không tồn tại `/etc/ssl/cert.pem`), lấy danh sách Root CA chuẩn quốc tế trực tiếp từ `tls.rootCertificates.join('\n')` của Node.js trước khi nối với `Switch Google Root CA`, đảm bảo `combined-ca-bundle.pem` luôn đầy đủ ~150 Root CA quốc tế + MITM CA.
2. **Xác thực & Cài đặt Windows Certificate Store không phụ thuộc `openssl`**:
   - Tính SHA-256 fingerprint của `rootCA.crt` trực tiếp bằng `crypto.X509Certificate` (hoặc `node-forge`).
   - Kiểm tra trạng thái trust trên Windows bằng `certutil -user -verifystore "ROOT" "Switch Google Root CA"` (và fallback machine store).
   - Đồng bộ tự động bằng `certutil -user -addstore -f "ROOT" "<caCertPath>"` (Current User Root Store, không yêu cầu quyền Admin/UAC) và fallback sang `certutil -addstore -f "ROOT"`.
3. **Đồng bộ 2 chiều Windows Credential Manager (`zalando/go-keyring` format)**:
   - Hỗ trợ đọc/ghi Generic Credential `TargetName = "gemini:antigravity"` trên Windows để `agy.exe` tự động nhận diện phiên đăng nhập từ `switch-google`.

### 3.7. Tối Ưu Tốc Độ Tối Đa (In-Memory DNS Cache) & ComboBox Chọn Model Direct Link
1. **In-Memory DNS Cache (TTL = 300s) trong `createUpstreamLookup()` (`src/mitm/mitmServer.ts`)**:
   - Tạo `private upstreamDnsCache = new Map<string, { addresses: string[]; expiresAt: number }>()` với TTL `300_000ms` (5 phút) kèm cơ chế stale-while-revalidate.
   - Giảm thời gian phân giải IP thật của `cloudcode-pa.googleapis.com` / `daily-cloudcode-pa.googleapis.com` từ `~50ms` xuống `< 0.05ms`.
2. **Lưu Trữ Cấu Hình `direct_link_model` & API Quản Lý Model Direct Link (`src/mitm/mitmServer.ts`, `src/server/api.ts`)**:
   - Lưu trong SQLite settings (`manager.getStorage().getSqlite().getSetting('direct_link_model', 'ide-default')` / `setSetting('direct_link_model', mode)`).
   - Danh sách các chế độ/model hợp lệ (`ALLOWED_DIRECT_LINK_MODELS`):
     + `'ide-default'`: **Theo lựa chọn trong Antigravity IDE** (giữ nguyên `parsedBody.model` gốc từ IDE, chỉ áp dụng fallback chain khi chạm quota 429).
     + `'smart-routing'`: **Smart-Routing (Tự động tối ưu theo độ khó)** — dùng `SmartRouter.calculateComplexity()` chọn `gemini-3.8-flash-high` cho tác vụ nhanh/ngắn và nâng cấp lên `gemini-4-argon-high` / `claude-sonnet-5-5-high` cho tác vụ phức tạp.
     + `'gemini-3.8-flash-high'`: **Siêu tốc (<100ms First-Token, khuyên dùng khi code)**.
     + `'gemini-2.5-flash'`: **Phản hồi nhanh (Flash 2.5)**.
     + `'gemini-2.5-pro'`: **Tư duy sâu & Phân tích logic (Pro 2.5)**.
     + `'gemini-4-argon-high'`: **Pro Coding (Gemini 3.8 Pro / Argon High)**.
     + `'claude-sonnet-5-5-high'`: **Đối soát đa mô hình (Claude 3.7 / 5.5 Sonnet High)**.
   - Thứ tự ưu tiên trong `handleGenerationRequest()` (Pipeline B):
     1. Nếu `directLinkModel !== 'ide-default'`: Áp dụng trực tiếp chế độ `directLinkModel` (`'smart-routing'` hoặc ép cố định model đã chọn qua `resolveUpstreamModel(directLinkModel)` kèm fallback chain).
     2. Nếu `directLinkModel === 'ide-default'`: Nếu có `activeSystemCombo` thì chạy theo combo, nếu không có thì giữ nguyên `originalModel` mà Antigravity IDE gửi lên.
   - **Zero-Ban Safety Guard**: Chỉ thay đổi duy nhất trường `"model"` trong JSON payload của Pipeline B (`streamGenerateContent` / `generateContent`), giữ nguyên 100% các trường và native headers khác; tuyệt đối không can thiệp Pipeline A.
   - Expose qua:
     + `GET /api/mitm/status`: bổ sung trường `directLinkModel` và `effectiveModel`.
     + `GET /api/mitm/model` & `POST /api/mitm/model` (`{ model: string }`): đọc và cập nhật `directLinkModel` tức thì (Zero-Reload).
3. **Giao Diện Model Selector ComboBox Trên Thẻ Direct Link (`public/index.html`, `public/js/management-view.js`)**:
   - Tích hợp `<select id="mitm-model-select">` chuẩn **UniFi OS Studio Dark UI** (4 nhóm `<optgroup>` theo đặc tả của `@design`) ngay cạnh nút *Kích Hoạt / Dừng Direct Link* trong `.mitm-banner`.
   - Khi người dùng đổi model trên ComboBox, gọi `POST /api/mitm/model`, hiển thị Toast xác nhận và có hiệu lực ngay ở request tiếp theo từ Antigravity IDE.

### 3.8. Kiến Trúc Zero-Human-in-the-Loop Autonomous Engine v2.2
1. **Đồng Bộ Hiến Pháp Tự Trị Không Cần Duyệt Tay (`/Users/hoangquoc/AGENTS.md` & `/Users/hoangquoc/switch-google/AGENTS.md`)**:
   - Thay thế quy tắc cũ (*"DỪNG LẠI VÀ CHỜ PHẢN HỒI... Không được bắt đầu sửa code cho đến khi User xác nhận đồng ý"*) bằng **Cổng Đôi Tự Trị Khép Kín (Dual Autonomous Gatekeepers)**:
     + **Gate 1 (`@phan-bac` — Technical Gatekeeper)**: Chấm điểm định lượng (`Feasibility >= 80`, `Data Safety == 100`, `Backward Compatibility >= 90`) dựa trên các tiêu chí `MAC-xx` của `@phan-tich`. Khi đạt chuẩn, tự động cấp `AUTO_PASS_TOKEN` kèm `Allowed Files Scope` để `@dev` thi công ngay lập tức mà không dừng chờ User gõ "OK".
     + **Gate 2 (`@qc` — Machine Verification & Self-Healing Circuit Breaker)**: Kiểm định độc lập 4 tầng (`type-check` + `build` + `jest` + `live daemon probe`). Nếu phát hiện lỗi, kích hoạt `FAILURE_DIAGNOSTIC.json` cho `@dev` tự chữa lành tối đa 3 vòng (`MAX_RETRIES = 3`); nếu quá 3 vòng không đạt 100% PASS thì tự động Rollback Git về checkpoint sạch ban đầu.
2. **Tự Động Hóa Lệnh Kiểm Định Toàn Diện (`package.json` -> `npm run verify:autonomous`)**:
   - Bổ sung script `"verify:autonomous": "npm run type-check && npm run build && npm test"` trong `/Users/hoangquoc/switch-google/package.json` để `@dev` và `@qc` thực thi kiểm định chuẩn hóa chỉ với 1 lệnh duy nhất.

### 3.9. Khắc Phục Lỗi `HTTP 404 Not Found: Requested entity was not found` Trong Direct Link (`Task ID: AUTO-20261130-03`)
1. **Bảo Toàn Tuyệt Đối `originalModel` Ở Chế Độ `'ide-default'` & Bộ Lọc `isCloudCodeNativeModel()` (`src/mitm/mitmServer.ts`)**:
   - Xây dựng hàm `isCloudCodeNativeModel(model: string): boolean` lọc bỏ 100% các model bên thứ 3 không thuộc Google CloudCode (`baidu/...`, `openrouter/...`, `:free`, `deepseek*`, `gpt-*`, `o1-*`, `o3-*`, `qwen*`, `ernie*`, `llama*`, `mistral*`), chỉ giữ lại các model native hợp lệ trên CloudCode (`gemini-*`, `claude-*`).
   - Khi `directLinkModel === 'ide-default'`: **TUYỆT ĐỐI KHÔNG** để `activeSystemCombo` (vốn thiết kế cho OpenAI Gateway `:1909`) ghi đè lên `originalModel` của Antigravity IDE (`gemini-4-neon-medium`, `gemini-3.5-flash-lite`, `gemini-4-hydrogen-sonar`...). Đặt `originalModel` của IDE làm candidate số 1 (`index 0`), theo sau là các model dự phòng từ `fallbackMgr.getUpstreamFallbackChain(originalModel)` đã lọc qua `isCloudCodeNativeModel()`.
   - Khi `directLinkModel` là `combo:<id>` hoặc `smart-routing`: Sau khi lọc qua `isCloudCodeNativeModel()`, luôn nối `originalModel` của IDE vào cuối danh sách `modelCandidates` làm chốt cứu sinh cuối cùng.
   - Cập nhật `getEffectiveDirectLinkModel()`: khi `mode === 'ide-default'`, trả về `'ide-default (Theo Antigravity IDE)'`.
2. **Kích Hoạt Failover Khi Gặp `HTTP 404` Từ Google CloudCode (`src/mitm/mitmServer.ts`)**:
   - Xóa bỏ điều kiện `&& statusCode !== 404` tại `handleGenerationRequest()`, sửa thành `if (statusCode >= 400)` để khi một model candidate trả về `404 Not Found`, hệ thống lập tức `reject({ status: 404, message: errMsg })` và chuyển sang thử model hợp lệ kế tiếp (hoặc `originalModel` gốc của IDE) thay vì pipe lỗi `404` về làm đứt phiên chat của Antigravity IDE.
3. **Bảo Toàn Token Hợp Lệ & Lượt Cứu Sinh Cuối Cùng (`Native IDE Session Fallback`)**:
   - Nếu profile xoay vòng không có OAuth/Token hợp lệ (`web_session_cookie` hoặc `api_key`), tự động dùng `resolveStableManagementAuthHeader(req.headers['authorization'])`.
   - Nếu toàn bộ vòng lặp xoay tua vẫn gặp lỗi (`404`/`403`), thực hiện 1 lượt Passthrough cứu sinh cuối cùng với nguyên bản `req.headers['authorization']` và `rawBodyBuffer` gốc của Antigravity IDE trước khi trả lỗi.

### 3.10. Chuẩn Hóa Giao Diện Khung Chia Cách & Bảng Quản Lý Chi Tiết Dịch Vụ AI (`Task ID: AUTO-20261130-04`)
1. **Xóa Sổ 100% Biến CSS Ảo & Đóng Khung Chia Cách Sắc Nét (`public/css/components.css`, `public/index.html`, `public/js/providers-view.js`, `public/js/subscriptions-view.js`, `public/js/management-view.js`)**:
   - Thay thế toàn bộ 43 vị trí sử dụng biến CSS không tồn tại trong `tokens.css`:
     + `var(--bg-card)` ➔ `var(--bg-surface)`
     + `var(--border-color)` ➔ `var(--border-default)` (khung ngoài) và `var(--border-subtle)` (vạch ngăn nội bộ)
     + `var(--color-primary)` ➔ `var(--brand)`
     + `var(--text-main)` ➔ `var(--text-primary)`
     + `var(--color-danger)` ➔ `var(--status-err)`
   - Định nghĩa hệ thống class chuyên biệt trong `public/css/components.css`:
     + `.provider-card`: `background: var(--bg-surface); border: 1.5px solid var(--border-default); border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); cursor: pointer;`
     + `.provider-card--enabled`: `border-color: var(--brand-border); border-left: 4px solid var(--brand);`
     + `.provider-card--selected`: `border-color: var(--brand); box-shadow: var(--brand-glow);`
     + Chia tách mỗi ô dịch vụ thành 4 khoang có vạch ngăn rõ ràng: Khoang Header (`border-bottom: 1px solid var(--border-subtle)`), Khoang Endpoint Gateway (`background: var(--bg-code); border: 1px solid var(--border-subtle)`), Khoang Models Chips (`border: 1px solid var(--border-default)`), và Khoang Footer thao tác (`border-top: 1px solid var(--border-subtle)`).
2. **Tương Tác 1-Click Mở Bảng Quản Lý Chi Tiết Của Từng Dịch Vụ (`selectAndManageProvider(id, event)`)**:
   - Gắn `onclick="selectAndManageProvider('${p.id}', event)"` lên toàn bộ thẻ `.provider-card` (các nút con dùng `event.stopPropagation()`).
   - Khi người dùng bấm vào bất kỳ ô dịch vụ nào, ô đó được đánh dấu `.provider-card--selected` và mở ngay **Bảng Quản Lý Chi Tiết Dịch Vụ (`#provider-inspector-container`)** hiển thị đầy đủ 4 phân khu cho riêng dịch vụ đang chọn:
     + **Phân khu 1 (Header & Quick Actions)**: Tên dịch vụ, Badge phân loại, Công tắc Bật/Tắt nhanh, nút **🧪 Test Kết Nối Live**, nút **🔄 Quét & Nạp Models Tự Động từ `/models`**, nút **⚙️ Mở Cửa Sổ Cấu Hình Đầy Đủ**.
     + **Phân khu 2 (Quản Lý Xác Thực & Endpoint Trực Tiếp)**: Sửa nhanh `Endpoint Base URL`, `API Key` (kèm nút 👁️ Hiện/Ẩn Key và bảo toàn Key cũ khi không thay đổi), Độ ưu tiên (`Priority`), chế độ `Miễn Phí`, và nút **💾 Lưu Cấu Hình**.
     + **Phân khu 3 (Interactive Model Chips Manager)**: Hiển thị danh sách từng Model của dịch vụ với nút `×` xóa nhanh từng model, nút copy tên model 1-click, và ô nhập `+ Thêm model mới` trực tiếp vào dịch vụ đó.
     + **Phân khu 4 (API Endpoint & cURL Preview)**: Hiển thị câu lệnh mẫu gọi qua cổng `http://localhost:1909/v1/chat/completions` với model của dịch vụ đang chọn.

### 3.11. Cô Lập Trạng Thái Direct Link (OFF = Antigravity Nguyên Bản 100%, ON = Switch Google) (`Task ID: AUTO-20261202-01`)
1. **Nguyên Tắc Vàng Bật/Tắt Sạch Sẽ (Strict Lifecycle Isolation — `MAC-20`, `MAC-21`, `MAC-22`)**:
   - **Khi Direct Link đang TẮT (`running === false`)**: Antigravity IDE phải ở trạng thái nguyên bản 100% — kết nối thẳng tới Google (`cloudcode-pa.googleapis.com`, `daily-cloudcode-pa.googleapis.com`), không bị chuyển hướng `/etc/hosts`, không bị tiêm CA/proxyStrictSSL vào `settings.json`, không bị chèn block `SWITCH-GOOGLE ROOT CA` vào `/etc/ssl/cert.pem`, và không bị ghi đè macOS Keychain (`service="gemini", account="antigravity"`).
   - **Chặn 100% các điểm tiêm ngầm (Zero Silent Injection)**:
     + `/api/mitm/status` (`src/server/api.ts`) chỉ đọc trạng thái (Read-Only), **TUYỆT ĐỐI KHÔNG** gọi `injectAntigravityIdeSettings()`, `syncSystemSslCertPem()`, hay `exportActiveSessionToAntigravityKeychain()`.
     + `CertManager.ensureRootCA()` (`src/mitm/certManager.ts`) gỡ bỏ hoàn toàn lời gọi `injectAntigravityIdeSettings()`; chỉ thao tác trong `~/.config/switch-google/mitm/`.
     + `ProfileManager.setActiveProfile()` (`src/profiles/manager.ts`) gỡ bỏ lời gọi vô điều kiện `exportActiveSessionToAntigravityKeychain()`; chỉ đồng bộ Keychain khi Direct Link đang thực sự chạy (`mitm.getStatus().running === true`).
     + `CertManager.syncRootCAToKeychain(options?: { injectIde?: boolean })` mặc định `injectIde = false`; `/api/mitm/cert/sync` chỉ truyền `injectIde: mitm.getStatus().running`.
   - **Thứ tự kích hoạt an toàn trong `MitmServer.start()` (`src/mitm/mitmServer.ts`)**:
     + Chỉ tiêm `injectAntigravityIdeSettings()`, `syncSystemSslCertPem()`, `exportActiveSessionToAntigravityKeychain()` **SAU KHI** `tryListen()` lắng nghe thành công trên cổng HTTPS. Nếu bind port thất bại, không được để lại dấu vết tiêm bẩn nào trên hệ thống.
2. **Cơ Chế Backup Idempotent & Restore Toàn Vẹn (`Data Safety == 100/100`)**:
   - **Backup & Restore Keychain (`src/profiles/manager.ts`)**:
     + Trước khi ghi đè entry Keychain `service="gemini", account="antigravity"`, lưu bản sao lưu phiên gốc vào `~/.config/switch-google/mitm/antigravity-keychain-backup.json` (quyền `0o600`, cấu trúc `{ existed: boolean, rawValue: string | null, injectedAt, injectedEmail }`).
     + **Idempotent Guard**: Nếu tệp backup đã tồn tại thì **KHÔNG ghi đè** (tránh lưu nhầm token do `switch-google` tự tiêm ở lần đổi profile trước đó).
     + Sử dụng `execFileSync('security', ['add-generic-password', '-U', '-a', 'antigravity', '-s', 'gemini', '-w', value], { stdio: 'ignore' })` thay vì nội suy chuỗi shell (chống Shell Injection).
     + Hàm `restoreAntigravityKeychain()` khôi phục nguyên bản giá trị gốc (hoặc xóa entry nếu `existed === false`) rồi xóa tệp backup.
   - **Backup & Restore `settings.json` (`src/mitm/certManager.ts`)**:
     + Backup trạng thái gốc của 3 khóa (`antigravity.caCertificates`, `geminicodeassist.agent.additionalTrustedCertificates`, `http.proxyStrictSSL`) vào `~/.config/switch-google/mitm/antigravity-settings-backup.json` (quyền `0o600`, idempotent). Không ghi đè nếu `settings.json` có lỗi cú pháp JSON.
     + Hàm `removeAntigravityIdeSettings()` khôi phục đúng giá trị cũ (hoặc xóa đúng 3 khóa đã tiêm), giữ nguyên toàn bộ cài đặt cá nhân khác của người dùng.
   - **Gỡ Block CA An Toàn Trên `/etc/ssl/cert.pem` (`src/mitm/certManager.ts`)**:
     + Hàm `removeSystemSslCertPem()` chỉ gỡ đúng block `# BEGIN SWITCH-GOOGLE ROOT CA ... # END SWITCH-GOOGLE ROOT CA`. Trước khi ghi đè file, **bắt buộc xác minh nội dung còn lại vẫn chứa `> 50` chứng chỉ (`-----BEGIN CERTIFICATE-----`)** để bảo vệ tuyệt đối chuỗi Root CA hệ điều hành.
   - **Phát Hiện & Gỡ `/etc/hosts` Triệt Để (`src/mitm/dnsManager.ts`)**:
     + Bổ sung `DnsManager.hasAnyRedirect()`: trả về `true` nếu tồn tại bất kỳ domain nào trong `TARGET_DOMAINS` (`some(...)`) hoặc còn sót marker `# BEGIN SWITCH-GOOGLE MITM`.
     + Bổ sung `DnsManager.disable()`: gỡ toàn bộ block `# BEGIN SWITCH-GOOGLE MITM ... # END SWITCH-GOOGLE MITM` và trả về `{ removed, needsSudo, command }`.
   - **Ranh Giới Tắt Tự Động (`mitm.stop()` & `POST /api/mitm/restore`)**:
     + `mitm.stop()` và endpoint mới `POST /api/mitm/restore` tự động gọi trọn bộ chuỗi khôi phục: `DnsManager.disable()` + `CertManager.removeAntigravityIdeSettings()` + `CertManager.removeSystemSslCertPem()` + `ProfileManager.restoreAntigravityKeychain()`.
3. **Chẩn Đoán Trạng Thái & Giao Diện 3 Trạng Thái Trên `.mitm-banner` (`MAC-23` — `src/server/api.ts`, `public/js/management-view.js`, `public/css/components.css`, `public/index.html`)**:
   - `GET /api/mitm/status` bổ sung các trường chẩn đoán tương thích ngược: `hostsRedirectActive`, `antigravityInjected`, `systemCertPemInjected`, `keychainInjected`, `staleRedirectDetected`, `restoreCommand`.
   - Giao diện `.mitm-banner` hiển thị 3 trạng thái rõ ràng dùng 100% Design Tokens chuẩn:
     1. **Nguyên Bản (`MẶC ĐỊNH · ANTIGRAVITY GỐC`)**: khi `!running && !staleRedirectDetected` (ẩn cảnh báo lệch Root CA).
     2. **Đang Chạy (`ĐANG BẬT · SWITCH GOOGLE`)**: khi `running === true` (viền trái sáng `var(--brand)`).
     3. **Treo Cấu Hình (`TREO CẤU HÌNH · CẦN KHÔI PHỤC`)**: khi `!running && staleRedirectDetected`, hiển thị hộp cảnh báo `#mitm-stale-redirect-alert` liệt kê từng dấu vết còn sót kèm nút 1-click **`🧹 Khôi Phục Antigravity Về Mặc Định`** (`POST /api/mitm/restore`), nút **`⚡ Bật Lại Direct Link`**, và nút copy lệnh `sudo` khi thiếu quyền.
   - Hiển thị rõ trạng thái tài khoản bị Google khóa TOS (`isBlockedAntigravity: true`) kèm link kháng nghị để phân biệt với lỗi kết nối Direct Link.
4. **Kiểm Thử Cô Lập (Hermetic Unit Tests)**:
   - Toàn bộ unit test cho `MAC-20` → `MAC-23` trong `tests/mitm.test.ts` và `tests/certManager.test.ts` phải sử dụng thư mục tạm / mock executor, tuyệt đối không chạm vào `/etc/hosts`, `/etc/ssl/cert.pem`, `settings.json` hay Keychain thật của hệ thống.

### 3.12. Khắc Phục Triệt Để Gemini Web Mode — Cách 1 Bắt Cookie Chrome 1-Click (`Task ID: AUTO-20261202-02-FIX`)
1. **Cô Lập Profile Bền Vững Theo Tài Khoản & Chống Nhiễm Chéo Cookie (`MAC-24` — `src/services/webAuthAutomator.ts`)**:
   - Thay vì dùng chung 1 thư mục `chrome_auth_profile` duy nhất cho mọi tài khoản, tách thư mục profile bền vững theo hash của `targetEmail` (hoặc `'default'`): `~/.switch-google/chrome_auth_profiles/<sha256(normalizedEmail).slice(0,12)>`.
   - Đảm bảo vừa giữ được lịch sử/trust score cho từng tài khoản, vừa **chống tuyệt đối rò rỉ/gán nhầm cookie** của tài khoản A sang tài khoản B; nếu `targetEmail` được chỉ định và email đọc được trên phiên không khớp thì không tự chốt nhầm.
   - Đảm bảo khi chạy dưới `root` (LaunchDaemon), `chownSync` an toàn cho cả thư mục cha (`chrome_auth_profiles`) lẫn thư mục con thuộc user desktop (`uid`/`gid`), chỉ khi mới tạo hoặc đang thuộc `root`.
2. **Loại Bỏ Cờ Automation/ChromeDriver Rác & Chống Shell Injection (`MAC-25` — `src/services/webAuthAutomator.ts`)**:
   - Loại bỏ toàn bộ cờ automation/Selenium giả trên macOS: `--no-sandbox`, `--disable-setuid-sandbox`, `--disable-gpu`, `--disable-background-networking`, `--exclude-switches=enable-automation`, `--disable-infobars`. Dọn sạch dead code không sử dụng (`getPersistentAuthProfileDir`, `listChromeUserProfiles`, `findTrustedChromeProfile`).
   - Khi daemon chạy dưới `root`, spawn Chrome qua `launchctl asuser <uid> sudo -n -H -u <username> ...` để chạy đúng phiên GUI Aqua (non-interactive, giữ `HOME`).
   - Thay thế 100% các lệnh `exec`/`execSync` nội suy chuỗi biến bằng `execFile`/`execFileSync` (các điểm `id -u`, `pkill -f --user-data-dir=...`, `osascript` activate Chrome) để triệt tiêu Shell Injection.
3. **Dọn Sạch Phiên Mồ Côi, Chống Race Condition & Sửa Ngược UX Hủy Phiên (`MAC-26` — `src/services/webAuthAutomator.ts`, `src/profiles/rotator.ts`, `public/js/switch-view.js`, `public/index.html`)**:
   - **Tắt auto-spawn ngầm**: `AccountRotator` (`src/profiles/rotator.ts`) tuyệt đối không tự gọi `triggerAutoUpgradeToWeb()` khi nhận 403 `TOS_VIOLATION`.
   - **Hủy phiên triệt để (`cancelActiveWebCapture`)**: Lưu `profileDir` trong `ActiveCaptureSession`; khi hủy, gửi `Browser.close` qua CDP trước khi đóng client, gọi `cleanupOrphanAuthChrome(profileDir)` (và dọn các orphan bám vào `chrome_auth_profile*` ngay cả khi `activeCaptureSession === null`).
   - **Race Condition Guard trong `finally`**: Chỉ chạy `cleanupOrphanAuthChrome(profileDir)` khi `!activeCaptureSession || activeCaptureSession.id === session.id || activeCaptureSession.profileDir !== profileDir`, tránh đóng nhầm Chrome của phiên mới vừa mở.
   - **Sửa lỗi ngược UX (`public/js/switch-view.js`)**: Khi người dùng bấm `Hủy Phiên Này` và `POST /api/login/web/cancel` trả `success: true`, ẩn hoàn toàn `#web-capture-stale-warning` (`style.display = 'none'`).
   - **Fallback mượt sang Cách 2**: Khi gặp cảnh báo Google *"Trình duyệt hoặc ứng dụng này có thể không an toàn"* hoặc timeout do `--remote-debugging-port`, hiển thị rõ nút chuyển nhanh sang **Cách 2 (Dán Cookie từ Chrome thường)** trong Modal.
4. **Kiểm Thử Tự Động & Đồng Bộ Live Daemon (`MAC-27` — `tests/webAuthAutomator.test.ts`)**:
   - Bổ sung đầy đủ unit test cô lập kiểm chứng: `getActiveWebCaptureStatus()`, `cancelActiveWebCapture()` (kể cả dọn orphan), phân tách profile theo hash email, danh sách `launchArgs` sạch trên macOS, không sử dụng `exec`/`execSync` nội suy chuỗi, và `rotator.ts` không tự auto-spawn Chrome khi gặp 403.
   - Bắt buộc chạy `npm run verify:autonomous` và khởi động lại LaunchDaemon sau bản build cuối cùng trước khi bàn giao `@qc`.

---

## 4. TIÊU CHÍ NGHIỆM THU MÁY (MACHINE_ACCEPTANCE_CRITERIA - MAC)
Hệ thống chỉ đạt chuẩn khi vượt qua 27 tiêu chí tự động đo lường:

1. `MAC-01 [PASS-THROUGH BODY INTEGRITY]`:
   - Gửi request `POST /v1internal:loadCodeAssist` với payload `{ "project": "test" }`.
   - Kết quả: Body gửi lên Google upstream KHÔNG được chứa thuộc tính `"model"`.
   - Logic: `('model' in forwardedBody) === false`.

2. `MAC-02 [DYNAMIC HOST PRESERVATION]`:
   - Gửi request với header `Host: cloudcode-pa.googleapis.com`.
   - Kết quả: Upstream connection trỏ tới `cloudcode-pa.googleapis.com`, header `host` upstream là `cloudcode-pa.googleapis.com`.
   - Logic: `upstreamHost === 'cloudcode-pa.googleapis.com'`.

3. `MAC-03 [SESSION IDENTITY STABILITY]`:
   - Các request tới `loadCodeAssist`, `fetchUserInfo` liên tiếp trong 10 lượt phải luôn dùng token của cùng 1 profile (Active profile), không bị tráo đổi sang account khác trong pool.
   - Logic: `Array.from(new Set(tokensUsedForAuth)).length === 1`.

4. `MAC-04 [GOOGLE RPC ERROR SCHEMA COMPLIANCE]`:
   - Khi giả lập lỗi 429 hoặc 500, payload JSON trả về phải chứa đầy đủ `{ error: { code, message, status } }`.
   - Logic: `res.error.code !== undefined && res.error.message !== undefined && res.error.status !== undefined`.

5. `MAC-05 [KEYCHAIN FINGERPRINT VERIFICATION]`:
   - Lệnh `CertManager.isCertTrusted()` và `CertManager.checkKeychainSyncStatus()` phải trả về `true` khi cert trên đĩa khớp fingerprint với System Keychain.
   - Logic: `certSha256 === keychainCertSha256`.

6. `MAC-06 [ANTIGRAVITY CA BUNDLE & SSL_CERT_FILE VERIFICATION]`:
   - File `~/.config/switch-google/mitm/combined-ca-bundle.pem` và `/etc/ssl/cert.pem` đều chứa chứng chỉ `Switch Google Root CA` hiện tại; `~/Library/Application Support/Antigravity IDE/User/settings.json` có `"antigravity.caCertificates"` trỏ đúng tới `combined-ca-bundle.pem`.
   - Logic: `settings['antigravity.caCertificates'].endsWith('combined-ca-bundle.pem') && fs.readFileSync('/etc/ssl/cert.pem', 'utf8').includes('Switch Google Root CA')`.

7. `MAC-07 [ANTIGRAVITY KEYRING SESSION & AGY RUNTIME E2E]`:
   - Keyring `security find-generic-password -a "antigravity" -s "gemini" -w` có prefix `go-keyring-base64:` hợp lệ và tiến trình `/Users/hoangquoc/.gemini/bin/agy` gọi `loadCodeAssist` qua `127.0.0.1:443` với `SSL_CERT_FILE=/etc/ssl/cert.pem` đạt `valid=true`, `net_error` trống (0 lỗi TLS x509).

8. `MAC-08 [WIN32 CROSS-PLATFORM CA BUNDLE & STORE VERIFICATION]`:
   - Khi chạy trong môi trường Windows (hoặc unit test giả lập `win32` không có `/etc/ssl/cert.pem`), `ensureCombinedCaBundle()` phải tự động nhúng danh sách `tls.rootCertificates` (> 50 chứng chỉ quốc tế) cùng `Switch Google Root CA`; tính fingerprint bằng Node.js native `crypto`/`node-forge` không gọi `openssl` CLI.
   - Logic: `combinedBundle.split('-----BEGIN CERTIFICATE-----').length > 50 && combinedBundle.includes('BEGIN SWITCH-GOOGLE ROOT CA')`.

9. `MAC-09 [UPSTREAM DNS CACHE SUB-MILLISECOND LOOKUP]`:
   - Lần gọi `createUpstreamLookup()` thứ 2 trở đi cho cùng domain (`cloudcode-pa.googleapis.com` / `daily-cloudcode-pa.googleapis.com`) trong vòng TTL 300s phải đọc trực tiếp từ `upstreamDnsCache` mà không gọi lại `dns.Resolver.resolve4()`, thời gian phân giải `< 1ms`.
   - Logic: `cachedAddresses.length > 0 && lookupDurationMs < 1`.

10. `MAC-10 [DIRECT LINK MODEL COMBOBOX & API OVERRIDE]`:
    - API `POST /api/mitm/model` lưu và trả về đúng `directLinkModel` (`'ide-default'`, `'smart-routing'`, `'gemini-3.8-flash-high'`, `'gemini-2.5-pro'`, `'gemini-4-argon-high'`, `'claude-sonnet-5-5-high'`); `GET /api/mitm/status` trả về `directLinkModel` khớp 100%, và UI có phần tử `#mitm-model-select` đầy đủ các tùy chọn.
    - Logic: `status.directLinkModel === selectedModel && html.includes('id="mitm-model-select"')`.

11. `MAC-11 [ZERO-HITL AUTONOMOUS GOVERNANCE & VERIFY PIPELINE]`:
    - Tệp `/Users/hoangquoc/AGENTS.md` và `/Users/hoangquoc/switch-google/AGENTS.md` được cập nhật sang chuẩn **Zero-Human-in-the-Loop Autonomous Engine v2.2** (sử dụng `AUTO_PASS_TOKEN` + `QC_PASS_VERIFIED` thay cho dừng chờ User gõ "OK"), và lệnh `npm run verify:autonomous` thực thi thành công 100% (`Exit Code == 0`).
    - Logic: `fs.existsSync('/Users/hoangquoc/switch-google/AGENTS.md') && !fs.readFileSync('/Users/hoangquoc/AGENTS.md', 'utf8').includes('DỪNG LẠI VÀ CHỜ PHẢN HỒI') && verifyAutonomousExitCode === 0`.

12. `MAC-12 [IDE-DEFAULT TRUE MODEL PRESERVATION]`:
    - Khi `directLinkModel === 'ide-default'`, dù trên hệ thống đang bật `activeSystemCombo` ("AI") chứa bất kỳ model nào, `resolveGenerationModelCandidates({ model: 'gemini-4-neon-medium' })` phải luôn trả về `'gemini-4-neon-medium'` ở vị trí đầu tiên (`candidates[0] === 'gemini-4-neon-medium'`).
    - Logic: `candidates[0] === 'gemini-4-neon-medium'`.

13. `MAC-13 [HTTP 404 AUTOMATIC MODEL FAILOVER]`:
    - Khi candidate model đầu tiên trả về `HTTP 404 Not Found` từ Google CloudCode upstream, `handleGenerationRequest()` phải bắt lỗi `404` và tự động thử sang candidate model hợp lệ kế tiếp để trả về `200 OK`, không pipe lỗi `404` trực tiếp về Antigravity IDE.
    - Logic: `upstreamAttempts >= 2 && finalResponseStatus === 200`.

14. `MAC-14 [NON-CLOUDCODE EXTERNAL MODEL FILTERING]`:
    - Hàm `isCloudCodeNativeModel()` và `resolveGenerationModelCandidates()` phải lọc bỏ 100% các model bên thứ 3 (`baidu/ernie-5.5-flash-preview:free`, `deepseek-v3`, `gpt-4o`, `openrouter/...`) khỏi `modelCandidates` gửi lên `cloudcode-pa.googleapis.com`.
    - Logic: `candidates.every(m => !m.includes('/') && !m.includes('deepseek') && !m.includes('ernie')) === true`.

15. `MAC-15 [VALID OAUTH TOKEN & NATIVE IDE SESSION FALLBACK]`:
    - Nếu profile xoay tua có token không phải OAuth (`web_session_cookie`) hoặc gặp lỗi `404`/`403` do lệch `project` ID, hệ thống phải tự động fallback về token OAuth hợp lệ / header `Authorization` và `rawBodyBuffer` gốc của Antigravity IDE.
    - Logic: `forwardedAuthHeader !== 'Bearer web_session_cookie'`.

16. `MAC-16 [ZERO-UNDEFINED CSS TOKENS & SHARP COMPARTMENT FRAMES]`:
    - Quét toàn bộ tệp trong `public/js/` và `public/index.html`, tuyệt đối không còn chứa các biến CSS không tồn tại: `var(--border-color)`, `var(--bg-card)`, `var(--color-primary)`, `var(--text-main)`, `var(--color-danger)`. Toàn bộ `.provider-card` có viền sắc nét `1.5px solid var(--border-default)`, nền `var(--bg-surface)` và 4 khoang phân tách rõ ràng.
    - Logic: `!content.includes('--border-color') && !content.includes('--bg-card') && hasCompartmentStyles === true`.

17. `MAC-17 [PROVIDER CARD 1-CLICK INTERACTIVE INSPECTOR]`:
    - Bấm vào bất kỳ vị trí nào trên ô `.provider-card` (thông qua hàm `selectAndManageProvider(id, event)`), thẻ đó nhận class `.provider-card--selected` và hiển thị Bảng Quản Lý Chi Tiết (`#provider-inspector-container`) chứa đầy đủ 4 phân khu (Quick Actions, Authentication & Endpoint Inline Edit, Interactive Model Chips Manager với nút xóa/thêm model, API Call Preview). Các nút con (`switch`, `test`, `delete`) có `stopPropagation()`.
    - Logic: `inspectorContainer !== null && cardHasOnClick === true && stopPropagationCount >= 2`.

18. `MAC-18 [API KEY DATA INTEGRITY ON INLINE/MODAL SAVE]`:
    - Khi lưu cấu hình từ Inspector hoặc Modal, nếu người dùng chỉ thêm/xóa model hoặc đổi URL mà không gõ lại API Key (giá trị masked `sk-...`), backend và frontend phải bảo toàn nguyên vẹn API Key gốc trong SQLite/storage, không bị ghi đè thành chuỗi masked hoặc chuỗi rỗng.
    - Logic: `savedProvider.apiKey === originalApiKey`.

19. `MAC-19 [SYNCHRONIZED DARK/LIGHT MODAL & INSPECTOR THEME]`:
    - Giao diện Modal `#provider-config-modal` và `#provider-inspector-container` sử dụng chuẩn `var(--bg-surface)`, `var(--border-default)`, `var(--text-primary)`, hiển thị tương phản sắc nét trên cả Dark Mode (`--theme: dark`) và Light Mode.
    - Logic: `modalStyles.backgroundColor === 'var(--bg-surface)' && modalStyles.borderColor === 'var(--border-default)'`.

20. `MAC-20 [DIRECT LINK OFF = NATIVE ANTIGRAVITY RESTORE]`:
    - Khi tắt Direct Link (`mitm.stop()` hoặc `POST /api/mitm/restore`), hệ thống phải: (a) gỡ block `# BEGIN SWITCH-GOOGLE MITM ... # END SWITCH-GOOGLE MITM` khỏi `/etc/hosts` (qua `DnsManager.disable()`), (b) khôi phục nguyên bản 3 khóa (`antigravity.caCertificates`, `geminicodeassist.agent.additionalTrustedCertificates`, `http.proxyStrictSSL`) trong `settings.json` từ backup idempotent mà không làm hỏng cài đặt khác, (c) gỡ block `# BEGIN SWITCH-GOOGLE ROOT CA` khỏi `/etc/ssl/cert.pem` sau khi xác minh còn `> 50` chứng chỉ gốc, và (d) khôi phục entry Keychain `gemini/antigravity` từ backup quyền `0o600` (qua `execFileSync` không shell injection).
    - Logic: `!hostsRedirectActive && !antigravityInjected && !systemCertPemInjected && !keychainInjected && remainingCerts > 50`.

21. `MAC-21 [ZERO SILENT INJECTION WHEN DIRECT LINK OFF]`:
    - Khi Direct Link đang TẮT (`running === false`), các thao tác `GET /api/mitm/status`, `CertManager.ensureRootCA()`, `ProfileManager.setActiveProfile()`, và `CertManager.syncRootCAToKeychain()` (mặc định `injectIde: false`) tuyệt đối KHÔNG được tiêm vào `settings.json`, `/etc/ssl/cert.pem`, hay macOS Keychain.
    - Logic: `injectCallsWhenStopped === 0 && keychainExportCallsWhenStopped === 0`.

22. `MAC-22 [STRICT START/STOP LIFECYCLE BOUNDARY]`:
    - `MitmServer.start()` chỉ thực hiện tiêm settings/cert/keychain SAU KHI `tryListen()` lắng nghe thành công; nếu bind port thất bại thì không tiêm gì. `MitmServer.stop()` phải tự động chạy chuỗi khôi phục toàn phần của `MAC-20` ngay lập tức (không phụ thuộc `beforeExit`).
    - Logic: `failedStartInjectCount === 0 && stopRestoreExecuted === true`.

23. `MAC-23 [STALE REDIRECT DIAGNOSTICS & 3-STATE BANNER UI]`:
    - `GET /api/mitm/status` trả về đầy đủ `hostsRedirectActive` (dựa trên `DnsManager.hasAnyRedirect()`), `antigravityInjected`, `systemCertPemInjected`, `keychainInjected`, `staleRedirectDetected`, `restoreCommand`. Giao diện `.mitm-banner` hiển thị đúng 3 trạng thái (`MẶC ĐỊNH · ANTIGRAVITY GỐC`, `ĐANG BẬT · SWITCH GOOGLE`, `TREO CẤU HÌNH · CẦN KHÔI PHỤC` kèm hộp `#mitm-stale-redirect-alert` và nút 1-click gọi `POST /api/mitm/restore`). Toàn bộ unit test chạy cô lập (hermetic) không chạm tệp thật của máy.
    - Logic: `status.staleRedirectDetected === (!status.running && (status.hostsRedirectActive || status.antigravityInjected || status.systemCertPemInjected || status.keychainInjected)) && uiHasRestoreAction === true`.

24. `MAC-24 [PER-ACCOUNT ISOLATED AUTH PROFILE & ZERO CROSS-ACCOUNT COOKIE LEAK]`:
    - Thư mục profile Chrome bền vững phải tách riêng theo hash `targetEmail` (`~/.switch-google/chrome_auth_profiles/<sha256(email).slice(0,12)>` hoặc `default`), đồng thời kiểm khớp `targetEmail` khi trích xuất phiên (không chốt nhầm cookie của tài khoản A cho tài khoản B). Khi chạy dưới `root`, cả thư mục cha lẫn thư mục con đều được `chownSync` an toàn về user desktop (`uid`/`gid`).
    - Logic: `getProfileDir('a@gmail.com') !== getProfileDir('b@gmail.com') && crossAccountCookieAssigned === false`.

25. `MAC-25 [CLEAN MACOS CHROME FLAGS & ZERO SHELL INJECTION]`:
    - Danh sách `launchArgs` trên macOS không chứa bất kỳ cờ automation/ChromeDriver giả nào (`--no-sandbox`, `--disable-setuid-sandbox`, `--disable-gpu`, `--disable-background-networking`, `--exclude-switches=enable-automation`, `--disable-infobars`), đã dọn dead code (`getPersistentAuthProfileDir`, `listChromeUserProfiles`, `findTrustedChromeProfile`). Khi chạy dưới `root`, dùng `launchctl asuser <uid> sudo -n -H -u <username> ...`, và 100% lệnh gọi `id`, `pkill`, `osascript` dùng `execFile`/`execFileSync` (không nội suy chuỗi shell).
    - Logic: `forbiddenFlagsFound.length === 0 && shellInterpolatedExecCalls === 0`.

26. `MAC-26 [ORPHAN CLEANUP, RACE GUARD, FIXED CANCEL UX & FALLBACK]`:
    - `cancelActiveWebCapture()` gọi CDP `Browser.close` và `cleanupOrphanAuthChrome(profileDir)` (kể cả khi `activeCaptureSession === null` nhưng còn orphan `chrome_auth_profile*`). Khối `finally` của `autoCaptureGeminiWebSession()` chỉ dọn `profileDir` khi phiên hiện tại vẫn là chủ sở hữu (`!active || active.id === session.id || active.profileDir !== profileDir`). Trong `public/js/switch-view.js`, bấm `Hủy Phiên Này` thành công phải đặt `#web-capture-stale-warning` về `display: 'none'`. `rotator.ts` không tự mở Chrome khi gặp 403. Modal hiển thị nút chuyển nhanh sang Cách 2 khi Google chặn đăng nhập hoặc timeout.
    - Logic: `orphanKilledOnCancel === true && raceKilledNewSession === false && staleWarningDisplayAfterCancel === 'none' && rotatorAutoSpawnOn403 === false`.

27. `MAC-27 [AUTOMATED UNIT TEST COVERAGE & FRESH LIVE DAEMON]`:
    - `tests/webAuthAutomator.test.ts` có đầy đủ unit test cô lập bao phủ `MAC-24`, `MAC-25`, `MAC-26`; `npm run verify:autonomous` đạt `Exit Code: 0`; và LaunchDaemon chạy bản `dist/` mới nhất (thời điểm khởi động PID daemon `>=` mtime của `dist/services/webAuthAutomator.js`).
    - Logic: `verifyAutonomousExitCode === 0 && daemonStartTime >= distMtime`.

---

## 5. KẾ HOẠCH TRIỂN KHAI CHO @dev (DEV EXECUTION STEPS)
1. Bước 1: Cập nhật `src/mitm/certManager.ts` thêm `checkKeychainSyncStatus()` và làm sạch logic kiểm tra fingerprint.
2. Bước 2: Tái cấu trúc `handleFastPipe()` trong `src/mitm/mitmServer.ts`:
   - Tách hàm `handleManagementRequest()` (Pipeline A) và `handleGenerationRequest()` (Pipeline B).
   - Dynamic host resolution dựa trên client request.
   - Chuẩn hoá error response theo Google RPC.
3. Bước 3: Cập nhật `src/server/api.ts` để expose `certSynced` cho Web UI.
4. Bước 4: Chạy build `npm run build` và kiểm thử tự động với bộ test suite.
