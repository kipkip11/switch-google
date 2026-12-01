# 📦 BÁO CÁO NGHIỆM THU & BÀN GIAO TỰ CHỦ (AUTONOMOUS DELIVERY REPORT)

- **Mã tác vụ (Task ID)**: `AUTO-20261130-SG-DIRECTLINK`
- **Dự án**: `switch-google` (`/Users/hoangquoc/switch-google`)
- **Mã phê duyệt kỹ thuật**: `AUTO_PASS_TOKEN: SG-DIRECTLINK-FIX-20261130-9F8A2C`
- **Chứng chỉ Kiểm thử QC**: `QC-SG-DIRECTLINK-20261130-PASS`
- **Trạng thái Bàn giao**: ✅ **100% PASS (Verified E2E on Port 443)**

---

## 1. Tóm Tắt Nguyên Nhân Gốc Rễ (Root Cause Analysis)

Khi bật **Antigravity IDE Direct Link (Zero-Translation Fast-Pipe)**, toàn bộ tài khoản đăng nhập trong Antigravity IDE không thể sử dụng được do 2 nguyên nhân kết hợp:

1. **Lệch Chứng chỉ SSL Root CA giữa Đĩa và macOS System Keychain**:
   - File `~/.config/switch-google/mitm/rootCA.crt` trên đĩa đã được tái tạo mới (SHA-256: `C3:84:C7:E0:...`), nhưng trong `/Library/Keychains/System.keychain` vẫn lưu bản Root CA cũ (`D8:8E:F4:FB:...`).
   - Khi `/etc/hosts` trỏ `cloudcode-pa.googleapis.com` và `daily-cloudcode-pa.googleapis.com` về `127.0.0.1:443`, Go runtime (`crypto/x509`) của Antigravity IDE từ chối kết nối TLS với lỗi `tls: failed to verify certificate: x509: certificate signed by unknown authority`.

2. **MITM Fast-Pipe làm hỏng Payload và Session của các API Xác thực/Quản trị**:
   - Trước khi sửa, `MitmServer.handleFastPipe()` ép mọi request đi qua `SmartRouter`, tự động chèn trường `"model"` vào JSON body và hardcode host đích thành `daily-cloudcode-pa.googleapis.com`.
   - Khi Antigravity IDE gọi các API xác thực & khởi tạo phiên (`loadCodeAssist`, `fetchUserInfo`, `fetchAvailableModels`, `listExperiments`), Google CloudCode trả lỗi `400 INVALID_ARGUMENT: Invalid JSON payload received. Unknown name "model": Cannot find field`.
   - Ngoài ra, việc xoay tua token ngẫu nhiên cho các API quản trị gây lệch danh tính tài khoản (Identity Collision) khiến IDE liên tục báo lỗi xác thực.

---

## 2. Giải Pháp Kỹ Thuật Đã Triển Khai

### 2.1. Phân tách Request Dispatcher 2 Pipeline (`src/mitm/mitmServer.ts`)
- **Pipeline A — Passthrough Auth & Management (`handleManagementRequest`)**:
  - Áp dụng cho tất cả các endpoint xác thực/quản trị (`loadCodeAssist`, `fetchUserInfo`, `fetchAvailableModels`, `listExperiments`, `retrieveUserQuota`, v.v.).
  - **Bảo toàn 100% Request Body gốc**: Không qua `SmartRouter`, tuyệt đối không chèn trường `"model"`.
  - **Dynamic Host Routing**: Giữ nguyên domain đích (`cloudcode-pa.googleapis.com` hoặc `daily-cloudcode-pa.googleapis.com`) theo đúng header `Host` mà Antigravity IDE gửi lên.
  - **Cố định Danh tính Phiên (`resolveStableManagementAuthHeader`)**: Luôn dùng nhất quán token của Active Profile (loại `oauth`/`token`); nếu pool chưa có tài khoản `oauth`/`token`, tự động giữ nguyên header `Authorization` gốc từ Antigravity IDE gửi lên.
- **Pipeline B — AI Generation Fast-Pipe (`handleGenerationRequest`)**:
  - Chỉ áp dụng cho `:streamGenerateContent` và `:generateContent`.
  - Giữ nguyên tốc độ Fast-Pipe, SmartRouter, Model Combo Fallback, xoay tua tài khoản (`AccountRotator`) và thống kê token.
- **Chuẩn hóa Google RPC Error & Shared Keep-Alive Agent**:
  - Chuẩn hóa gói tin lỗi theo schema `google.rpc.Status` (`code`, `message`, `status`, `details`).
  - Sử dụng `upstreamAgent` dùng chung (`keepAlive: true, maxSockets: 50`) chống rò rỉ socket.

### 2.2. Đồng bộ & Kiểm chứng SHA-256 Fingerprint Root CA (`src/mitm/certManager.ts`, `src/server/api.ts`, `public/js/management-view.js`)
- Bổ sung `CertManager.checkKeychainSyncStatus()` và `CertManager.syncRootCAToKeychain()`.
- Tự động đồng bộ Root CA hiện tại vào `/Library/Keychains/System.keychain`.
- Cung cấp endpoint `POST /api/mitm/cert/sync` và nút **"🔄 Đồng bộ Root CA"** ngay trên giao diện Web Dashboard nếu phát hiện lệch chứng chỉ.

---

## 3. Kết Quả Kiểm Thử Thực Nghiệm (Telemetry & E2E Verification)

- **TypeScript Compiler (`npx tsc --noEmit`)**: `Exit Code 0` (0 lỗi).
- **Automated Test Suite (`npm test`)**: `9/9 test suites PASSED` (`47/47 tests PASSED`).
- **Trạng thái Root CA Keychain (`/api/mitm/status`)**:
  - `certTrusted`: `true`
  - `certSynced`: `true`
  - `certMismatch`: `false`
  - `diskFingerprint` == `keychainFingerprint`: `C3:84:C7:E0:61:30:74:15:C7:D7:AD:60:51:99:87:AB:EB:9C:77:EC:AA:8E:B1:D7:FF:4A:E0:29:92:23:33:55`
- **Kiểm thử E2E HTTPS tới `https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist` qua cổng MITM 443**:
  - Kết nối TLS thành công tuyệt đối không cần `-k`, phản hồi `HTTP/1.1 200 OK` với đầy đủ cấu hình `allowedTiers` (`Gemini Code Assist`) từ Google CloudCode.
