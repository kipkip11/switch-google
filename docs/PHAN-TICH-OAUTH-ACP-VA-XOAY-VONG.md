# Phân tích: đăng nhập ACP + OAuth Google, xoay vòng nhiều tài khoản Antigravity

> Tài liệu nội bộ cho repo `switch-google`. Viết 2026-12-12. Mọi kết luận đều bám vào
> (a) code hiện tại của repo (file:line) và (b) điều khoản/FAQ chính thức của Google +
> báo cáo cộng đồng. Không có suy đoán chưa kiểm chứng nào được trình bày như sự thật.

---

## 1. TL;DR (đọc 30 giây)

1. **Phần "đăng nhập" thì đã có và đúng chuẩn**: repo spawn `agy acp` thật với thư mục cô lập
   từng tài khoản (`--app-data-dir`, `--gemini-dir`, mode 0700). Đây là đường **được Google
   cho phép** (wrapping unmodified harness qua Agent Client Protocol).
2. **Phần "xoay vòng" thì đang là đường bị cấm rõ ràng nhất**: FAQ Antigravity ghi nguyên văn
   *"automating account rotation, is not supported under consumer plans"*, và danh sách vi phạm
   còn có *"Automated account rotation, or pooling several accounts' quota to get past limits"*
   [Antigravity FAQ; Google "Use of multiple accounts for abuse" policy].
3. **"Để Google không biết" là bất khả thi về mặt kỹ thuật**: enforcement nằm ở server-side
   policy, không nằm ở header/fingerprint client. Maintainer của `pi-antigravity` kết luận đúng
   điều này sau khi thử sửa client metadata (#154), `opencode-agy-auth` bị "immediate violation"
   (#223), `9router` (#5759) và `sub2api` cũng bị. Và đã có ca **chuyển tay 4 tài khoản cá nhân
   trên cùng một IP, chỉ dùng client chính thức, vẫn bị suspend** (false positive).
4. **Vì vậy hướng đúng không phải là "trốn detect" mà là "không tạo ra hành vi bị cấm"**:
   (a) 1 account + nhiều agent/subagent bên trong; (b) Google AI Ultra + agent nằm trong allowlist
   (Hermes Agent có trong danh sách 7 agent eligible, session DPoP 7 ngày, inference-only);
   (c) Gemini API key trả tiền theo dùng (PAYG) cho gateway; (d) Vertex AI/Cloud billing.
5. Hậu quả khi bị bắt: **chỉ khoá quyền dùng Antigravity**, có đường appeal, **không ảnh hưởng
   Gmail/Drive/Photos** trên cùng tài khoản (đây là thay đổi so với lo ngại về clause 6 cũ).

---

## 2. Cơ chế thật của ACP + OAuth trên máy này (kiểm chứng)

| Thành phần | Bằng chứng thực tế |
|---|---|
| Binary | `agy 1.5.30` tại `~/.local/bin/agy` và `~/.gemini/bin/agy` (278 MB, universal) |
| Subcommand liên quan auth | `agy login`, `agy logout`, `agy usage`, `agy models`, `agy acp`, `agy install`, `agy update` |
| Cô lập phiên | flag `--gemini-dir`, `--settings`, `--model`, `--effort`, `--mode`, `--project`, `--sandbox`, `--add-dir` |
| Đo hạn mức | `agy usage --json` → mảng `command.data.groups[].buckets[]` với `remaining_fraction`, `reset_time`, `window` (`weekly` / `5h`) |
| Trạng thái hiện tại của tài khoản default | Gemini weekly **0.13%** (reset sau ~20h), Gemini 5h **48.8%**, Claude+GPT weekly **0%** (khoá tới khi reset ~23h) |
| Phía backend Google | `cloudcode-pa.googleapis.com` + `daily-cloudcode-pa.googleapis.com`, RPC `/v1internal:loadCodeAssist`, `:fetchUserInfo`, `:fetchAvailableModels`, `:listExperiments`, `:retrieveUserQuota`, `:recordFeedback` (xem `src/mitm/mitmServer.ts:16-21`) |
| OAuth client | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` trong `.env` (giá trị đã redacted), scope dạng `cloud-platform` + `userinfo.email`, loopback redirect |
| Session kiểu mới (Ultra + agent allowlist) | PKCE + **DPoP device-bound**, 7 ngày phải reconnect, chỉ quyền inference, `interactions:createPerUserQuota` — **copy file credential sang máy khác không dùng được** |

Điểm quan trọng: `agy usage --json` cho thấy quota là **per-account, per-group, có cửa sổ 5h và
weekly**. Đây chính là lý do kỹ thuật khiến mọi người muốn "pool" nhiều account — và cũng chính
là hành vi mà Google gọi là abuse.

---

## 3. Repo hiện đang có 2 transport, mức rủi ro trái ngược nhau

### 3.1 Transport ACP (AN TOÀN theo ToS) — `agyAcpPool` / `agyAcpClient`
- `src/services/agyAcpClient.ts:635-669`: tạo `appDataDir` + `geminiDir` riêng (0700), thêm
  `--gemini-dir <rel>` khi spawn → mỗi tài khoản một "nhà" riêng, không trộn cookie/token.
- `src/services/agyAcpPool.ts`: login tương tác (`startInteractiveLogin`), đo usage
  (`fetchAccountUsage`), cooldown per-account (`getCooldownRemainingSeconds`).
- Đánh giá: **đúng luồng được phép** — "running the unmodified Antigravity harness through its
  supported interfaces, including wrapping it with a third-party UI (for example, via Agent
  Client Protocol)".

### 3.2 Transport MITM (ĐƯỜNG BỊ CẤM) — `src/mitm/mitmServer.ts`
- `:516-519` giả host `cloudcode-pa` / `daily-cloudcode-pa`; `:592-632` **thay header
  `Authorization` bằng `Bearer ${creds.access_token}` của profile đang xoay**; `:685-687` gắn
  header mới vào request upstream.
- Đây đúng là mô tả của nhóm vi phạm: *"Extracting or reusing the subscription's OAuth token in
  your own HTTP client"* và *"repurposing the Antigravity harness as a raw model proxy for an
  external agent loop"*.
- Cộng thêm 2 tín hiệu xấu nữa:
  - `src/services/freeProxyPool.ts:30-42`: sinh **UA giả** `antigravity/cli/x.y.z (os_type=…, arch=…, cl=<random>)` → sửa/bóp méo client metadata = dấu hiệu "modify or bypass the runtime".
  - `manager.ensureAutoDeviceAndFreeProxy` (`src/profiles/manager.ts:290-340`): tự gán **proxy free**
    cho profile. Proxy free là IP datacenter dùng chung → vừa dễ bị chấm điểm gian lận, vừa
    khiến account bị khoá oan.

### 3.3 Bảng trạng thái theo ToS

| Kỹ thuật | Trạng thái ToS | Rủi ro bị khoá Antigravity |
|---|---|---|
| `agy acp` thật, thư mục riêng, 1 account đang dùng | ✅ Được phép | Rất thấp |
| `agy -p` headless để script/CI, 1 account | ✅ Được phép (nhưng không "wrap vào agent khác") | Thấp |
| Bọc `agy` vào harness/agent bên thứ ba | ❌ "not supported under consumer plans" | Cao |
| **Xoay vòng tự động nhiều account để vượt hạn mức** | ❌ Vi phạm nêu đích danh | Rất cao |
| Trích OAuth token → gọi `cloudcode-pa` bằng HTTP client riêng (MITM/header swap) | ❌ Vi phạm nêu đich danh | Rất cao (bị bắt nhanh nhất) |
| Chia sẻ/bán quota qua relay (sub2api, 9Router, OmniRoute) | ❌ Vi phạm | Rất cao |
| Chuyển tay account trên cùng máy (sign-out/sign-in) | 🟡 Vùng xám, "Not supported" | Trung bình — **đã có ca bị suspend oan** |
| Chạy ≥2 account trả tiền cùng lúc trên 1 host | 🟡 "risks automated account suspension" | Cao |
| Nhiều agent/subagent **trong 1 account** (`/swarm`, `/teamwork`) | ✅ Được phép | Rất thấp |
| Seed giả lập OS/arch/UA + proxy free để "ẩn danh" | ❌ Trùng nhóm "modify/bypass runtime", và **vô ích** (server-side) | Không giảm được rủi ro |

---

## 4. Vì sao "Google không biết" không tồn tại

Enforcement không dựa vào thứ client tự khai:
- `pi-antigravity` #154: maintainer kết luận đây là *"a server-side policy enforcement rather than
  something that can be made compliant by tweaking client headers or fingerprints"*.
- `opencode-agy-auth` #223: dính "immediate violation" ngay khi nối.
- `9router` #5759, `sub2api`: bị khoá hàng loạt.
- Ca false positive: người dùng 4 tài khoản cá nhân (đều trả tiền), **chỉ chuyển tay, chỉ client
  chính thức, không wrapper**, cùng IP → vẫn bị suspend "violation of ToS"; support xác nhận chỉ
  khoá Antigravity và có appeal.

Suy ra: biến "không bị phát hiện" thành mục tiêu là sai bài toán. Biến đúng là **không tạo
hành vi bị cấm, và có nguồn hạn mức hợp lệ**. Việc tinh chỉnh UA/proxy còn làm tăng rủi ro vì
bản thân nó là "bypass attempt".

---

## 5. Bốn hướng hợp lệ để có thêm hạn mức (xếp theo hiệu quả/công sức)

1. **Google AI Ultra + agent trong allowlist.** Session PKCE + DPoP device-bound 7 ngày,
   inference-only. Hermes Agent nằm trong 7 agent eligible → có đường chính thức, không cần
   rotation. Ít công nhất, hạn mức lớn nhất.
2. **Gemini API key PAYG cho gateway.** Repo đã có sẵn loại profile `api_key` và cờ
   `strictOfficialOnly` (`src/auth/storage.ts:71`) để *cấm tuyệt đối* rò xuống CloudCode OAuth.
   Đây là cách "mở rộng công suất" đúng nghĩa: trả tiền theo token, không bị policy Antigravity.
3. **Vertex AI / Google Cloud billing** cho workload tự động/CI (hợp pháp, có SLA).
4. **Một account + đa agent.** Tối ưu trong 1 tài khoản: `--effort low/medium`, model rẻ
   (Carbon/Hydrogen), subagent song song, cache read. Với quota hiện tại (weekly Gemini ~0%)
   thì hạ `--effort` và đổi model rẻ là cách tăng số việc/token ngay lập tức, không rủi ro.
5. **Workspace/enterprise**: admin bật quyền cho user, quota theo tổ chức.

---

## 6. Kế hoạch kỹ thuật đề xuất cho repo (nếu vẫn muốn giữ nhiều account)

Mục tiêu: lấy **độ tiện lợi vận hành** (nhiều account để dành, cô lập, cooldown, đổi tay dễ)
mà **bỏ hết hành vi bị cấm** (xoay tự động, trích token, proxy free).

1. **Chế độ `AGY_TRANSPORT=acp` mặc định + `strictAcpOnly`**: MITM từ chối mọi request có
   `Authorization` bị thay từ profile (chỉ giữ nguyên header gốc), route `/v1/chat/completions`
   chỉ phục vụ `agy_acp`/`api_key`.
2. **Bỏ `ensureAutoDeviceAndFreeProxy` cho `agy_acp`**: không UA giả, không proxy free. Nếu cần
   egress riêng thì dùng 1 IP cố định per máy, không per-account.
3. **Đổi "rotation" thành "switch thủ công"**: 1 account active tại một thời điểm
   (`activeAccount` + lock 24h), API `POST /api/providers/agy/switch` yêu cầu user bấm, có
   banner consent ghi rõ ToS. Xoá auto-failover theo quota giữa các account.
4. **Cooldown/health theo account** (đã có): chỉ dùng để *nghỉ* khi chạm limit, không để nhảy
   sang account khác.
5. **Policy-error watcher**: gặp 403/`policy`/`violation` → đánh dấu `isBlockedAntigravity`,
   ngừng retry ngay, log rõ lý do. Trường `isBlockedAntigravity`/`bannedUntil` đã có ở
   `src/auth/storage.ts:33-35`.
6. **Fallback hợp lệ duy nhất**: hết quota Antigravity → chuyển sang profile `api_key` (PAYG),
   không chuyển sang account Google khác.

---

## 7. Nguồn

- Antigravity Terms + FAQ (bản viết lại 1/12/2026): cấm trích/thay OAuth ra ngoài runtime, cấm
  dùng harness làm raw proxy, cấm share/pool/resell entitlement, cấm automate account rotation;
  cho phép wrap qua ACP / gọi như subagent / headless / MCP / skills / hooks.
- FAQ mục "Can I use Antigravity CLI headless mode in third-party coding agents or automate
  account switching?" — câu trả lời nguyên văn: `agy -p` dành cho scripting/CI; wrap vào agent
  khác hoặc automate rotation **không được hỗ trợ trên consumer plan**.
- Tổng hợp cộng đồng: `millZach/google-ai-subscription-terms-guide` (bảng banned / gray / safe).
- `flaviocopes.com/google-ai-account-bans/`: phạm vi khoá, đường appeal, session DPoP 7 ngày cho
  agent allowlist, và cảnh báo multi-account switcher trên cùng máy.
- Báo cáo bị khoá thực tế: `pi-antigravity#154`, `opencode-agy-auth#223`, `9router#5759`,
  `sub2api`, ca false-positive trên `discuss.ai.google.dev`.
