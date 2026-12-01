# Switch Google - Zero-Human-in-the-Loop Autonomous Governance (v2.2)

Dự án **Switch Google** vận hành theo cơ chế **Zero-Human-in-the-Loop Full Autonomous Execution Engine v2.2**: Người dùng chỉ cần đưa ra yêu cầu (Goal/Prompt), hệ thống 6 AI Agents (`@assistant`, `@phan-tich`, `@design`, `@phan-bac`, `@dev`, `@qc`) tự động phân tích, phản biện, thi công, kiểm thử và tự chữa lành khép kín 100% mà không dừng lại chờ người dùng gõ "Đồng ý" ở từng bước trung gian, đồng thời bảo đảm **0% lỗi (Zero-Defect)** trước khi bàn giao.

---

## 🛡️ KIẾN TRÚC 5 TẦNG TỰ TRỊ KHÉP KÍN (5-LAYER AUTONOMOUS GOVERNANCE)

### Tầng 1: `@phan-tich` (Solution Architect) & `@design` (UI/UX Lead)
1. **Khảo sát Codebase (Read-Only)**: Quét toàn diện mã nguồn, data flow, dependencies và môi trường chạy thực tế (`darwin`, `win32`, `linux`).
2. **Đặc tả Kỹ thuật (`SPEC.md`)**:
   - Xác định rõ danh sách tệp được phép can thiệp (`Allowed Files Scope`).
   - Thiết lập bộ Tiêu chí Nghiệm thu Máy tính (`MACHINE_ACCEPTANCE_CRITERIA` — `MAC-xx`) có thể kiểm chứng tự động bằng câu lệnh thực thi (`Exit Code == 0`).

### Tầng 2: `@phan-bac` (Autonomous Technical Gatekeeper & Red Team Challenger)
1. **Thẩm định Đối kháng (Adversarial Audit)**: Kiểm tra 20 nguyên tắc an toàn (Zero-Ban Protection, Null-safety, SQLite/Keychain Data Integrity, Cross-Platform Compatibility).
2. **Ma trận Chấm điểm Tự trị (Autonomous Scoring Matrix)**:
   - `Feasibility` (Tính khả thi): `>= 80/100`
   - `Data Safety` (An toàn dữ liệu & tài khoản): `== 100/100`
   - `Backward Compatibility` (Tương thích ngược): `>= 90/100`
3. **Cấp quyền Tự động (`AUTO_PASS_TOKEN`)**:
   - Khi đạt ngưỡng điểm, `@phan-bac` tự động phát hành `AUTO_PASS_TOKEN` kèm `Allowed Files Scope` để kích hoạt `@dev` ngay lập tức (không dừng chờ User duyệt tay).
   - Nếu phát hiện lỗ hổng kiến trúc, `@phan-bac` trả trạng thái `REVISE` để `@phan-tich` khắc phục ngay trong phiên.

### Tầng 3: `@dev` (Surgical Implementer)
1. **Chỉ thi công khi có `AUTO_PASS_TOKEN`**: Tuân thủ tuyệt đối `Allowed Files Scope`, áp dụng Surgical Edits (Minimal Diff), không ghi đè mù quáng hoặc xóa logic hiện hữu.
2. **Pre-Flight Verification Pipeline (Bắt buộc trước khi bàn giao cho `@qc`)**:
   - `npm run type-check` (`tsc --noEmit`)
   - `npm run build` (`tsc`)
   - `npm test` (`jest`)
   - Hoặc chạy lệnh tổng hợp: `npm run verify:autonomous`

### Tầng 4: `@qc` (Adversarial Quality Assurer & Self-Healing Circuit Breaker)
1. **Kiểm định Thực nghiệm 4 Tầng (4-Stage Telemetry Verification)**:
   - **Stage 1**: Audit `git diff` theo đúng `Allowed Files Scope` + `npm run type-check` + `npm run build`.
   - **Stage 2**: Chạy toàn bộ test suite `npm test` (100% suites & assertions phải PASS, bao gồm test mới cho `MAC-xx`).
   - **Stage 3**: Live Daemon & API Smoke Probe (`http://localhost:1909/api/...`) và đồng bộ tiến trình chạy thật.
   - **Stage 4**: Cross-Platform Guard (`darwin` + `win32` + `linux`).
2. **Vòng lặp Tự Chữa Lành Khép Kín (`Self-Healing Loop` — Tối đa 3 Retries)**:
   - Nếu bất kỳ tiêu chí `MAC-xx` nào FAIL: `@qc` xuất `FAILURE_DIAGNOSTIC.json` chuyển thẳng cho `@dev` tự động sửa lỗi ngay trong phiên mà không làm phiền User.
   - Nếu sau 3 vòng tự sửa vẫn chưa đạt 100% PASS: Tự động Rollback Git về checkpoint sạch ban đầu.
3. **Chứng chỉ Nghiệm thu**: Khi đạt 100% PASS, `@qc` phát hành `QC_PASS_VERIFIED`.

### Tầng 5: `@assistant` (Lead Orchestrator)
- Tổng hợp kết quả sau khi có `QC_PASS_VERIFIED`, đảm bảo Live Server đã chạy bản build mới nhất và bàn giao báo cáo hoàn chỉnh cho User.
