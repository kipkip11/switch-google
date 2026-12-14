# Giải pháp: Port có tài khoản Antigravity Google khi bị chặn

> Nghiên cứu ngày 2026-12-14, dựa trên mã nguồn `switch-google` hiện tại và tài liệu
> `docs/PHAN-TICH-OAUTH-ACP-VA-XOAY-VONG.md`. Mục tiêu: khi một port Antigravity bị Google
> chặn, port đó **vẫn tiếp tục phục vụ được** thay vì chết hẳn hoặc rơi vào vòng lặp retry vô ích.

---

## 1. Phân loại "bị chặn" trước khi chữa

Không phải mọi lỗi 403 đều giống nhau. Hệ thống phải phân biệt được 4 nhóm:

| Nhóm | Dấu hiệu upstream | Bản chất | Có tự hết không? | Hướng xử lý đúng |
|---|---|---|---|---|
| **A. Policy block** | 403 `TOS_VIOLATION`, `VALIDATION_REQUIRED`, `"This service has been disabled in this account"`, `"violation of Terms of Service"` | Tài khoản bị khóa quyền dùng Antigravity/CloudCode (thường do lộ/lạm dụng OAuth token, rotate account, proxy lạ) | Không tự hết sau 24h; cần appeal hoặc đổi kênh | Ngừng retry ngay, chuyển transport hợp lệ (Web Mode / API Key) hoặc appeal |
| **B. Eligibility / vùng** | 403 `PERMISSION_DENIED`, `SUBSCRIPTION_REQUIRED`, `"not eligible"`, `"not available in your location"` | Sai gói / sai vùng / chưa bật dịch vụ | Không (trừ khi đổi gói/đổi mạng hợp lệ) | Không coi là ban; báo đúng lý do cho user, không hạ cấp sang tài khoản khác nếu đang fixed |
| **C. Quota / rate limit** | 429, `QUOTA_EXHAUSTED`, `Third-party quota reached` | Hết hạn mức tạm thời | Có, theo cửa sổ reset | Cooldown + đọc `retryAfterSeconds`, không phải "bị chặn" |
| **D. Auth / mạng** | 401 `UNAUTHENTICATED`, `ACCESS_TOKEN_EXPIRED`, 302 cookie hết hạn, WAF 429/503 | Token/cookie hết hạn hoặc lỗi đường truyền | Có | Refresh token / re-login / đổi DNS-proxy hợp lệ |

**Điểm quan trọng:** hiện `rotator.markBanned()` đang gộp nhóm A và một phần nhóm B vào cùng một
cờ `isBanned` + khóa 24h, hết 24h thì `isAccountBanned()` tự mở lại và gọi tiếp → tài khoản bị
policy block sẽ bị **ban lặp 24h vô hạn**. Cần tách `blockType` và bỏ tự mở khóa theo thời gian
với nhóm A.

---

## 2. Hiện trạng trong repo (đã có gì, thiếu gì)

### Đã có
- `markBanned()` + `isAccountBanned()`: khóa tài khoản, lưu `isBlockedAntigravity` / `bannedUntil`
  vào SQLite (`src/profiles/rotator.ts:441-501`).
- `triggerAutoUpgradeToWeb()` / `autoRecoverBlockedAccounts()`: tự mở Chrome CDP lấy cookie
  Gemini Web rồi đổi profile sang `web_session` (`src/profiles/rotator.ts:139-176`,
  `src/services/webAuthAutomator.ts`).
- `callUpstreamGoogle()` đã có nhánh `web_session` gọi `generateContentGeminiWeb()` thay vì
  CloudCode (`src/server/openaiAdapter.ts:350-410`).
- API thủ công: `/api/profiles/:profile/upgrade-web`, `/set-cookies`, `/check-antigravity`,
  `/api/auto-recover`; UI có nút "Chuyển sang Gemini Web Mode" và nút Auto-Recover.
- Profile `api_key` (Google Official API) đã hỗ trợ trong `callUpstreamGoogle()` và
  `strictOfficialOnly`.

### Khoảng trống / lỗi liên quan
1. **Chỉ xử lý `type === 'oauth'`**: `autoRecoverBlockedAccounts()` lọc
   `p.isBlockedAntigravity && p.type === 'oauth'` (`rotator.ts:171`), CLI `auto-heal` cũng vậy
   (`cli.ts:144`). UI cũng chỉ hiện badge/nút Web Mode khi `p.type === 'oauth'`
   (`switch-view.js:295,451,513`). Trong khi đó tài khoản Antigravity dạng `token` (ví dụ
   `eco2026v2@gmail.com` trên máy hiện tại) bị chặn nhưng **không được chẩn đoán, không có nút
   chuyển Web Mode, không được auto-heal**.
2. **Không tự phục hồi khi request gặp 403**: `markBanned()` cố ý không auto-spawn Chrome
   (`rotator.ts:1001-1006`) để tránh treo phiên đăng nhập; nhưng cũng không có cơ chế chuyển
   transport hay chuyển cổng mặc định, nên port chết im lặng đến khi user tự bấm.
3. **Vòng lặp 24h**: policy-block là vĩnh viễn (cho tới khi appeal thành công) nhưng
   `isAccountBanned()` tự gỡ sau 24h (`rotator.ts:486-497`) → retry lại → 403 → khóa tiếp 24h.
4. **Đổi transport làm mất danh tính OAuth**: `upgradeOauthToWebSession()` đổi hẳn
   `prof.type = 'web_session'` (`manager.ts:443-460`), không còn đường quay lại OAuth khi tài
   khoản được mở khóa; `cli upgrade-web` còn không gọi `rotator.unbanAccount()`.
5. **Web Mode có giới hạn**: `callUpstreamGoogle()` nhánh `web_session` chỉ gọi
   `generateContentGeminiWeb()` với prompt phẳng, không có tool-calling gốc, không stream thật
   (giả lập SSE một chunk), chậm hơn CloudCode. Không phù hợp làm transport chính lâu dài cho
   coding agent có tools.
6. **Fixed mode + cổng bị ban**: đang ghim `fixed` vào cổng bị ban thì mọi request trả 403 cho
   đến khi đổi cổng/strategy (`rotator.buildPinnedUnavailableError`). Cần chính sách rõ ràng:
   `strict` (báo lỗi + gợi ý) hay `resilient` (tự chuyển sang transport dự phòng / cổng kế tiếp).

---

## 3. So sánh các giải pháp

| Giải pháp | Cách hoạt động | Ưu | Nhược / rủi ro | Kết luận |
|---|---|---|---|---|
| **1. Chuyển port sang Gemini Web Mode** (đã có sẵn) | Lấy cookie `gemini.google.com` qua Chrome CDP, gọi `generateContentGeminiWeb()` | Cứu được port ngay, không cần trả phí thêm, không dùng CloudCode token | Cần đăng nhập Chrome lần đầu; giới hạn tool/stream; giao diện web đổi là vỡ; là vùng xám ToS nếu tự động hóa hàng loạt | Dùng làm **transport dự phòng tạm thời**, không phải giải pháp lâu dài |
| **2. Chuyển port sang Google Official API Key (PAYG)** | Giữ nguyên tên port, đổi backend sang `api_key` (Gemini API) hoặc Vertex AI | **Hợp lệ 100% ToS**, ổn định, có SLA, hỗ trợ tool/stream chuẩn | Tốn phí theo token; cần tạo API key | **Khuyến nghị cho production / port bị block lâu dài** |
| **3. Dùng Antigravity ACP chính chủ (`agy acp` / `agy -p`)** | Chạy binary `agy` thật, thư mục cô lập, không trích OAuth ra HTTP client riêng | Được Google cho phép; không tạo hành vi bị cấm; giữ nguyên account | Nếu account đã bị policy-block ở mức account thì ACP cũng bị; chậm hơn direct API | **Transport mặc định nên dùng** thay cho MITM/header swap |
| **4. Appeal + chờ mở khóa** | Gửi appeal theo hướng dẫn trong email/thông báo của Google; chờ xác nhận | Cứu lại đúng tài khoản, không tốn phí | Không tức thời (thường 24h–vài ngày); không phải lúc nào cũng được chấp nhận | Quy trình bắt buộc cho nhóm A; không retry tự động trong lúc chờ |
| **5. Né tránh phát hiện** (UA giả, proxy free, xoay account) | Đổi fingerprint/IP/rotate để Google không biết | Không có | Càng làm nặng thêm vi phạm, bị ban nhanh hơn; đã được phân tích là vô ích | **Không làm** |
| **6. 1 account + nhiều agent / Ultra allowlist** | Dùng 1 tài khoản với subagent song song hoặc gói Ultra có agent trong allowlist | Hợp lệ, không cần rotation | Cần gói phù hợp | Khuyến nghị về dài hạn |

---

## 4. Kiến trúc đề xuất: "Port Health & Multi-Transport Failover"

Thay vì gắn port = 1 tài khoản = 1 transport, hãy cho mỗi **port logic** một chuỗi transport
dự phòng và một máy trạng thái sức khỏe.

```
Port (profile name, email, UI slot)
  │
  ├─ Transport 1: Antigravity CloudCode OAuth/Token (nhanh nhất, dễ bị policy block)
  ├─ Transport 2: Antigravity ACP chính chủ (`agy acp`) — nếu account còn dùng được
  ├─ Transport 3: Gemini Web Mode (`web_session` cookie) — cứu tạm
  ├─ Transport 4: Google Official API Key / Vertex AI — hợp lệ, ổn định
  └─ Transport 5: External Provider (OpenRouter/DeepSeek...) — nếu cấu hình
```

### 4.1. Máy trạng thái sức khỏe port

```ts
type PortBlockType = 'none' | 'policy' | 'eligibility' | 'quota' | 'auth' | 'network';

interface PortHealthState {
  blockType: PortBlockType;
  blockReason?: string;        // message gốc từ Google (rút gọn)
  blockedAt?: number;
  appealSubmittedAt?: number;
  retryAfter?: number;         // chỉ dùng cho quota/network
  nextProbeAt?: number;        // backoff cho policy: 6h → 24h → 72h → 7d
  activeTransport: 'cloudcode' | 'acp' | 'web_session' | 'api_key' | 'external';
  fallbackTransport?: 'acp' | 'web_session' | 'api_key' | 'external';
}
```

Quy tắc:
- `policy`: **không** tự unban theo thời gian. Chỉ unban khi probe nhẹ (ví dụ `checkAntigravityHealth`)
  thành công hoặc user bấm "Đã appeal thành công / Kiểm tra lại".
- `quota`: cooldown theo `retryAfter` như hiện tại.
- `eligibility`: không retry, không chuyển sang tài khoản khác nếu đang fixed; báo rõ "sai gói/vùng".

### 4.2. Bộ phân loại lỗi tập trung

Tạo `classifyAntigravityError(status, message): { type, retryable }` dùng chung cho
`openaiAdapter.ts`, `rotator.ts`, `mitmServer.ts`:
- `403` + `TOS_VIOLATION` / `service has been disabled` / `violation of Terms` → `policy`
- `403` + `PERMISSION_DENIED` / `SUBSCRIPTION_REQUIRED` / `not eligible` / `location` → `eligibility`
- `429` / `QUOTA_EXHAUSTED` → `quota`
- `401` / `UNAUTHENTICATED` / `ACCESS_TOKEN_EXPIRED` → `auth`
- còn lại → `network`

### 4.3. Luồng tự phục hồi (Auto-Heal Pipeline)

Khi `classifyAntigravityError` trả về `policy`:

1. Ghi `PortHealthState` vào SQLite, **ngừng retry ngay** trong request hiện tại (không chờ 24h).
2. Đưa port vào hàng đợi auto-heal **chạy nền, tuần tự** (không spawn Chrome trong request thread):
   - Nếu port có `fallbackTransport = 'api_key'` và đã cấu hình key → chuyển ngay, không cần
     trình duyệt, zero downtime.
   - Nếu chọn `web_session` → mở Chrome CDP (1 phiên/lúc), lấy cookie, đổi transport; nếu cần
     đăng nhập tay thì hiện thông báo trên UI và giữ port ở trạng thái `degraded`.
   - Nếu không có fallback → đánh dấu `degraded`, gợi ý user tạo API key hoặc appeal.
3. Với `fixed` mode: thêm cấu hình `fixedFallbackPolicy`:
   - `strict`: trả 503 kèm danh sách hành động (đổi cổng mặc định / bật Web Mode / API key).
   - `resilient`: dùng transport dự phòng của **chính port đó**; chỉ khi port không có fallback
     mới chuyển sang cổng healthy kế tiếp và cập nhật `activeProfile` (có log + toast).
4. Probe nền với backoff (6h → 24h → 72h → 7d) để tự quay lại CloudCode khi tài khoản được mở
   khóa; mỗi lần probe chỉ gọi 1 request health nhẹ, không đụng quota đáng kể.

### 4.4. Sửa các điểm lệch hiện tại

- Bỏ điều kiện `type === 'oauth'` ở `rotator.autoRecoverBlockedAccounts`, `cli auto-heal`, và
  3 chỗ trong `switch-view.js` → áp dụng cho cả `token`, `oauth`, `agy_acp`.
- `upgradeOauthToWebSession` không nên xóa mất khả năng quay lại OAuth: lưu
  `originalType`, `originalTokens` (hoặc giữ tokens nguyên vẹn) + thêm hành động "Quay lại
  Antigravity OAuth" sau khi appeal thành công.
- `cli upgrade-web` và mọi nơi đổi transport phải gọi `rotator.unbanAccount(profile)`.
- Với `web_session`, ghi rõ giới hạn tool-calling/stream trên UI; không dùng làm transport mặc
  định cho agent có tools nếu có API key.

---

## 5. Lộ trình triển khai trong repo

### Giai đoạn 1 — Sửa nhanh, giảm đau (ưu tiên cao)
- Thêm `classifyAntigravityError()` + `blockType` vào `rotator.markBanned()` /
  `isAccountBanned()`; bỏ auto-unban theo 24h với `policy` (chỉ unban khi probe thành công).
- Sửa `type === 'oauth'` → hỗ trợ cả `token` ở auto-heal + UI badge/nút.
- Thêm `fixedFallbackPolicy` (`strict`/`resilient`) vào `RotationConfig` + UI.
- `cli upgrade-web` gọi `unbanAccount`; lưu `originalType` khi chuyển Web Mode.
- Test: policy block không tự retry sau 24h; token-type được auto-heal; fixed strict/resilient.

### Giai đoạn 2 — Multi-transport thật sự
- Bảng `port_transports` (hoặc field trong `GoogleProfile`): liên kết `profileName` với
  `backupProfileName` (API key / web_session / ext provider).
- `resolvePortTransport(profileName)`: chọn transport theo health state; `openaiAdapter` và
  `mitmServer` đều đi qua hàm này.
- Hàng đợi auto-heal nền (single-flight Chrome, có lock như `isWebLoginInProgress`), API
  `/api/profiles/:profile/recover` trả trạng thái tiến trình.
- UI: badge `BLOCKED (policy)` + nút "Chuyển API Key", "Chuyển Web Mode", "Kiểm tra lại",
  "Đã appeal".

### Giai đoạn 3 — Vận hành ổn định
- Probe nền có backoff, lưu lịch sử block/appeal, cảnh báo khi toàn bộ port Google bị chặn.
- Mặc định khuyến nghị `agy acp` + API key PAYG cho production; hạn chế tối đa MITM/header swap
  và proxy free (theo kết luận trong `docs/PHAN-TICH-OAUTH-ACP-VA-XOAY-VONG.md`).

---

## 6. Khuyến nghị xử lý ngay trên máy hiện tại

- Daemon đang chạy `strategy = fixed`, cổng mặc định `eco2026v2@gmail.com` (type `token`) đang
  bị policy block 403; `kipkipv1@gmail.com` (oauth) cũng bị block. Cần đổi cổng mặc định sang
  một cổng đang healthy (ví dụ `tranhoangquoc.it2@gmail.com`, `tranhoangquoc.it@gmail.com`,
  `hoangquocit1@gmail.com`, hoặc `hoangnamkipkip@gmail.com` nếu Web Mode còn sống) hoặc đổi
  strategy trước khi tiếp tục dùng.
- Với 2 tài khoản bị block: không nên retry liên tục; gửi appeal nếu muốn dùng lại Antigravity,
  đồng thời cấu hình API key (PAYG) hoặc Web Mode làm transport dự phòng cho các port đó.
- Kiểm tra định kỳ bằng `POST /api/profiles/:profile/check-antigravity` sau khi appeal; chỉ
  unban khi health check trả về OK.

---

## 7. Trạng thái triển khai

### Giai đoạn 1 — ĐÃ HOÀN THÀNH
- `src/services/antigravityErrorClassifier.ts` phân loại lỗi dùng chung.
- `blockType = 'policy' | 'time'` lưu SQLite; policy block không tự mở sau 24h.
- Auto-heal/UI hỗ trợ cả `oauth` và `token`; `upgradeOauthToWebSession` bảo toàn
  `originalType`/`originalTokens` + API `restore-oauth`.
- `fixedFallbackPolicy: 'strict' | 'resilient'` trong `RotationConfig`, API và UI.

### Giai đoạn 2 — ĐÃ HOÀN THÀNH (phần cốt lõi)
- `src/services/portHealth.ts`: `PortHealthState` (blockReason, blockedAt, appealSubmittedAt,
  nextProbeAt, probeCount, fallbackProfile) + `resolvePortTransport()` + backoff probe
  6h → 24h → 72h → 7d.
- `GoogleProfile.fallbackProfile`: gắn profile dự phòng (`api_key` / `web_session` / `oauth` /
  `token`) cho một port. Khi port chính bị policy block, `AccountRotator.getNextAccount()` tự
  định tuyến credentials qua transport dự phòng (giữ nguyên tên port logic để thống kê/UI).
- `executeWithFailover`: gặp policy block lần đầu sẽ tự thử lại cùng port qua fallback
  (tối đa 1 lần/port); nếu fallback cũng bị block thì khóa cả fallback.
- Probe nền `probeBlockedAccounts()` chạy mỗi 5 phút (chỉ probe port đến hạn `nextProbeAt`),
  tự unban khi health check OK và tăng backoff khi vẫn bị block.
- API mới: `POST /api/profiles/:profile/fallback`, `POST /api/profiles/:profile/appeal`,
  `POST /api/profiles/:profile/recover`, `GET /api/profiles/:profile/health`.
- UI Port Inspector: hiển thị lý do/thời điểm block, probe kế tiếp, kháng nghị, trạng thái
  đang chạy qua dự phòng; nút "Kiểm tra lại", "Đã gửi kháng nghị", "Phục hồi Web Mode (nền)"
  và dropdown chọn transport dự phòng.
- Chưa làm (để Giai đoạn 3): hàng đợi auto-heal nền có lock toàn cục cho nhiều port cùng lúc,
  lịch sử block/appeal theo thời gian, cảnh báo khi toàn bộ port bị chặn, CLI cho fallback/appeal.
