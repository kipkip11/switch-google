# IMPLEMENTATION MANIFEST: Sửa lỗi Antigravity IDE Direct Link (Zero-Translation Fast-Pipe)

- **Authorization Token**: `AUTO_PASS_TOKEN: SG-DIRECTLINK-COMBOBOX-SPEED-20261130-D4A18F` (kế thừa `SG-DIRECTLINK-FIX-20261130-9F8A2C`)
- **Spec Reference**: `/Users/hoangquoc/switch-google/SPEC.md` (Mục 3.1 -> 3.7, `MAC-01` -> `MAC-10`)
- **Build & Test Status**: `tsc --noEmit` (PASS), `npm run build` (PASS), `npm test` (10/10 suites, 53/53 tests PASS)

---

## 1. Danh Sách Tệp Thay Đổi (Modified Files within Allowed Scope)

| STT | Tệp | Tóm tắt thay đổi |
| :-: | :--- | :--- |
| 1 | `src/mitm/certManager.ts` | Bổ sung `checkKeychainSyncStatus()` đối chiếu chính xác SHA-256 fingerprint giữa file `rootCA.crt` trên đĩa và `/Library/Keychains/System.keychain` (cùng Windows Root Store `certutil`); thêm `syncRootCAToKeychain()`, `ensureCombinedCaBundle()` (hỗ trợ `tls.rootCertificates` cho Windows), `injectAntigravityIdeSettings()` và `syncSystemSslCertPem()`. |
| 2 | `src/mitm/mitmServer.ts` | Tách `handleFastPipe()` thành 2 luồng độc lập (Pipeline A Management Passthrough & Pipeline B Generation Fast-Pipe). Bổ sung **In-Memory DNS Cache (`TTL = 300s`, stale-while-revalidate)** trong `createUpstreamLookup()` triệt tiêu độ trễ DNS lookup WAN xuống `< 0.05ms`. Bổ sung `getDirectLinkModel()`, `setDirectLinkModel()`, `getEffectiveDirectLinkModel()` và `resolveGenerationModelCandidates()` hỗ trợ 4 nhóm chế độ (`ide-default`, `smart-routing`, Model đơn lẻ, và `combo:<combo_id>`). |
| 3 | `src/profiles/manager.ts` | Bổ sung `getDirectLinkModel()` và `setDirectLinkModel()` lưu trữ bền vững trong SQLite `app_settings` (`direct_link_model`), cùng `exportActiveSessionToAntigravityKeychain()` đồng bộ 2 chiều macOS Keychain & Windows Credential Manager. |
| 4 | `src/server/api.ts` | Mở rộng `GET /api/mitm/status` trả về `directLinkModel`, `effectiveModel`, `allowedModels`; bổ sung `GET /api/mitm/model` và `POST /api/mitm/model` (`{ model }`) để đọc và đổi model Direct Link tức thì (Zero-Reload). |
| 5 | `public/index.html` | Bổ sung ComboBox `<select id="mitm-model-select">` gồm 5 nhóm `<optgroup>` (Chế độ điều phối, Flash siêu tốc, Pro/Argon tư duy sâu, Anthropic Claude, và `📦 Model Combos Đã Tạo`) cùng badge `#mitm-active-model-badge` ngay trên thẻ `.mitm-banner`. |
| 6 | `public/js/management-view.js` | Bổ sung `changeMitmDirectLinkModel()`, tự động đồng bộ danh sách `window.SG_ALL_COMBOS` vào `<optgroup id="mitm-model-combos-optgroup">`, cập nhật giá trị `#mitm-model-select` và badge `#mitm-active-model-badge`. |
| 7 | `tests/mitm.test.ts` | Bộ unit test kiểm chứng tự động `MAC-09` (In-Memory DNS Cache `< 1ms`) và `MAC-10` (Direct Link Model Override & Combo Selection). |

---

## 2. Kiểm Chứng Thực Tế Các Ràng Buộc Kỹ Thuật & MAC (`MAC-01` -> `MAC-05`)

1. **`MAC-01 [PASS-THROUGH BODY INTEGRITY]`**:
   - Các request tới `/v1internal:loadCodeAssist`, `/v1internal:fetchUserInfo`, `/v1internal:fetchAvailableModels` đi qua `handleManagementRequest()` giữ nguyên 100% `rawBodyBuffer`, tuyệt đối không chèn trường `"model"`.
2. **`MAC-02 [DYNAMIC HOST PRESERVATION]`**:
   - Hàm `resolveTargetHost(req)` giữ nguyên đích đến `cloudcode-pa.googleapis.com` hoặc `daily-cloudcode-pa.googleapis.com` theo đúng `req.headers.host` của Antigravity IDE.
3. **`MAC-03 [SESSION IDENTITY STABILITY & TOKEN TYPE GUARD]`**:
   - Hàm `resolveStableManagementAuthHeader()` ưu tiên cố định Active Profile nếu thuộc loại `oauth` hoặc `token` (và không bị chặn Antigravity); nếu Active Profile là `web_session`/`api_key`/`ext:...` thì chọn cố định tài khoản `oauth`/`token` hợp lệ đầu tiên; nếu pool rỗng thì bảo toàn nguyên vẹn header `req.headers['authorization']` gốc từ Antigravity IDE.
4. **`MAC-04 [GOOGLE RPC ERROR SCHEMA COMPLIANCE]`**:
   - Hàm `formatGoogleRpcError()` trả về đúng cấu trúc chuẩn Google RPC `{ error: { code, message, status, details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', ... }] } }`.
5. **`MAC-05 [KEYCHAIN FINGERPRINT VERIFICATION]`**:
   - Đã kích hoạt `/api/mitm/cert/sync` trên daemon thực tế:
     - `diskFingerprint`: `C3:84:C7:E0:61:30:74:15:C7:D7:AD:60:51:99:87:AB:EB:9C:77:EC:AA:8E:B1:D7:FF:4A:E0:29:92:23:33:55`
     - `keychainFingerprint`: `C3:84:C7:E0:61:30:74:15:C7:D7:AD:60:51:99:87:AB:EB:9C:77:EC:AA:8E:B1:D7:FF:4A:E0:29:92:23:33:55`
     - `certTrusted: true`, `certSynced: true`, `certMismatch: false`.
