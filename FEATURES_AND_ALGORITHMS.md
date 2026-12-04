# Switch Google — Tài Liệu Tổng Hợp Toàn Bộ Tính Năng & Thuật Toán (`v1.3.8`)

> **Phạm vi tài liệu:** Tài liệu hóa toàn bộ kiến trúc, danh mục tính năng (CLI, Web Dashboard, OpenAI Gateway, MITM Fast-Pipe, Multi-Provider, Daemon/Auto-Update) và chi tiết tất cả các thuật toán cốt lõi được cài đặt trong mã nguồn dự án `switch-google` (`switch-google@1.3.8`).
>
> **Nguyên tắc bảo mật:** Không lưu trữ khóa bí mật, OAuth client secret, access/refresh token, cookie hay khóa mã hóa thực tế trong tài liệu này.

---

## Mục Lục

1. [Tổng Quan Kiến Trúc & Bản Đồ Mã Nguồn](#1-tổng-quan-kiến-trúc--bản-đồ-mã-nguồn)
2. [Hệ Thống Lưu Trữ, Mã Hóa & Sao Lưu Dữ Liệu](#2-hệ-thống-lưu-trữ-mã-hóa--sao-lưu-dữ-liệu)
3. [Xác Thực Đa Nguồn & Quản Lý Profile](#3-xác-thực-đa-nguồn--quản-lý-profile)
4. [Thuật Toán Xoay Vòng Tài Khoản, Cân Bằng Tải & Phòng Vệ Lưu Lượng (`AccountRotator`)](#4-thuật-toán-xoay-vòng-tài-khoản-cân-bằng-tải--phòng-vệ-lưu-lượng-accountrotator)
5. [Thuật Toán Theo Dõi Hạn Mức & Chấm Điểm Sức Khỏe (`QuotaTracker`)](#5-thuật-toán-theo-dõi-hạn-mức--chấm-điểm-sức-khỏe-quotatracker)
6. [Thuật Toán Định Tuyến Thông Minh (`SmartRouter`)](#6-thuật-toán-định-tuyến-thông-minh-smartrouter)
7. [Thuật Toán Chuẩn Hóa Model & Chuỗi Dự Phòng (`ModelFallbackManager`)](#7-thuật-toán-chuẩn-hóa-model--chuỗi-dự-phòng-modelfallbackmanager)
8. [OpenAI-Compatible Gateway & Pipeline Chuyển Đổi Giao Thức (`openaiAdapter` + `schemaCleaner`)](#8-openai-compatible-gateway--pipeline-chuyển-đổi-giao-thức-openaiadapter--schemacleaner)
9. [Hệ Thống MITM Zero-Translation Fast-Pipe (Direct Link IDE)](#9-hệ-thống-mitm-zero-translation-fast-pipe-direct-link-ide)
10. [Driver Gemini Web Session & Tự Động Hóa Trình Duyệt CDP](#10-driver-gemini-web-session--tự-động-hóa-trình-duyệt-cdp)
11. [Hệ Sinh Thái External Providers (Multi-Provider Routing & Failover)](#11-hệ-sinh-thái-external-providers-multi-provider-routing--failover)
12. [Theo Dõi Sử Dụng Token & Telemetry Thời Gian Thực (`UsageTracker`)](#12-theo-dõi-sử-dụng-token--telemetry-thời-gian-thực-usagetracker)
13. [Mạng, Phát Hiện Proxy & Kết Nối Đa Thiết Bị (`ProxyDetector` & `TunnelManager`)](#13-mạng-phát-hiện-proxy--kết-nối-đa-thiết-bị-proxydetector--tunnelmanager)
14. [Daemon Đa Nền Tảng & Cơ Chế Tự Cập Nhật CI-Gated (`DaemonManager`)](#14-daemon-đa-nền-tảng--cơ-chế-tự-cập-nhật-ci-gated-daemonmanager)
15. [Giao Diện CLI & Web Dashboard (UniFi OS Studio) & Bản Đồ REST API](#15-giao-diện-cli--web-dashboard-unifi-os-studio--bản-đồ-rest-api)
16. [Phân Tích Rủi Ro TOS & Điểm Nghẽn Kiến Trúc Hiện Tại](#16-phân-tích-rủi-ro-tos--điểm-nghẽn-kiến-trúc-hiện-tại)

---

## 1. Tổng Quan Kiến Trúc & Bản Đồ Mã Nguồn

`switch-google` là một AI Gateway & Account Pool Switcher viết bằng **TypeScript / Node.js** (phụ thuộc tối thiểu: `express`, `commander`, `google-auth-library`, `node-forge`, `undici`, `open`, `dotenv`), cung cấp 4 mặt phẳng vận hành chính:

1. **OpenAI-Compatible Gateway (`/v1/*` trên cổng mặc định `1909`)**: Tiếp nhận chuẩn OpenAI Chat Completions (hỗ trợ streaming SSE, function/tool calling, reasoning/thinking), điều phối qua pool tài khoản Google hoặc 14+ nhà cung cấp ngoài.
2. **MITM Zero-Translation Fast-Pipe (`443` / fallback `8443`)**: Chặn và chuyển tiếp lưu lượng HTTPS gốc của IDE (`daily-cloudcode-pa.googleapis.com`, `cloudcode-pa.googleapis.com`) bằng 2 pipeline tách biệt (Management Passthrough và Generation Fast-Pipe).
3. **Web Dashboard ("UniFi OS Studio", 11 phân hệ quản trị)** và **CLI (`switch-google`)**: Quản lý cổng tài khoản, chiến lược xoay vòng, combo model, smart-routing inspector/simulator, virtual API keys, gói đăng ký (subscriptions), network tunnels, backup/restore và tự cập nhật.
4. **Background Daemon Đa Nền Tảng**: Quản lý vòng đời chạy ngầm (macOS LaunchAgent, Windows VBS Startup, Linux systemd user) kèm Auto-Update kiểm duyệt qua GitHub CI/CD.

### Sơ Đồ Luồng Xử Lý Tổng Thể

```text
                    ┌───────────────────────────────────────────┐
                    │ Client (IDE / CLI / Bot / OpenAI SDK)     │
                    └──────────────┬───────────────┬────────────┘
                                   │               │
                 HTTP /v1/*        │               │ HTTPS :443 (Hosts/PF Redirect)
                                   ▼               ▼
                    ┌──────────────────┐   ┌───────────────────────────┐
                    │ OpenAI Adapter   │   │ MITM Zero-Translation     │
                    │ + Context Compact│   │ Fast-Pipe Server          │
                    │ + Schema Cleaner │   │ ├─ Pipeline A: Management │
                    └────────┬─────────┘   │ └─ Pipeline B: Generation │
                             │             └─────────────┬─────────────┘
                             ▼                           ▼
                    ┌──────────────────────────────────────────┐
                    │ SmartRouter + ModelFallbackManager       │
                    │ (Phân loại độ phức tạp + EWMA + Chain)   │
                    └────────────────────┬─────────────────────┘
                                         ▼
                    ┌──────────────────────────────────────────┐
                    │ AccountRotator + QuotaTracker            │
                    │ (4 Strategies + SafeGuard + CircuitBrk)  │
                    └───────┬───────────────────────┬──────────┘
                            │                       │
        ┌───────────────────┼───────────────┐       ▼
        ▼                   ▼               ▼   ┌──────────────────────┐
  CloudCode API       Gemini Official   Gemini  │ External Providers   │
  (OAuth/Token)       API (API Key)     Web     │ (14+ OpenAI-compat:  │
                                        (Cookie)│  LM Studio, Ollama,  │
                                                │  AI Studio, Groq...) │
                                                └──────────────────────┘
```

### Bản Đồ Module Mã Nguồn (`src/` & `public/`)

| Nhóm | File | Số dòng | Trách nhiệm chính |
| :--- | :--- | ---: | :--- |
| **CLI** | `src/cli.ts` | 431 | 16 lệnh dòng lệnh (`login`, `add-key`, `add-token`, `add-cookie`, `login-web`, `upgrade-web`, `auto-heal`, `list`, `use`, `token`, `delete`, `import-antigravity`, `serve`, `daemon`, `autoupdate`, `update`) |
| **Auth & Storage** | `src/auth/oauth.ts` | 227 | OAuth2 loopback server (`localhost:8910`), refresh token 2 tầng |
| | `src/auth/storage.ts` | 566 | Mã hóa AES-256-GCM, cache RAM 2s, đồng bộ SQLite/JSON, backup & snapshot |
| | `src/storage/sqliteStorage.ts` | 1,243 | Dual-engine SQLite (`node:sqlite` + `FallbackSqliteDb` JSON), 5 bảng dữ liệu, cấu hình & subscriptions |
| **Pool & Routing** | `src/profiles/manager.ts` | 916 | Quản lý profile, RAM token cache, Virtual API Keys, Model Combos, Keychain backup/inject |
| | `src/profiles/rotator.ts` | 736 | 4 chiến lược xoay vòng, Token Pre-Warmer, Rate-Limit Guard, Soft Circuit Breaker, Failover |
| | `src/services/smartRouter.ts` | 329 | Phân tích độ phức tạp prompt, EWMA latency & penalty lỗi, xếp hạng model, trace 100 lượt |
| | `src/services/modelFallback.ts` | 178 | Chuẩn hóa alias model, chuỗi dự phòng tĩnh & heuristic |
| | `src/services/quotaTracker.ts` | 99 | Theo dõi hạn mức, tự phục hồi theo `resetTimeMs`, Health Score 0–100 |
| **Gateway & Server** | `src/server/api.ts` | 2,171 | Express server, 91 endpoints quản trị, analytics, backup, MITM, providers, daemon |
| | `src/server/openaiAdapter.ts` | 1,365 | OpenAI `/v1/chat/completions`, `/v1/models`, Context Compaction, SSE streaming, cascading fallback |
| | `src/server/schemaCleaner.ts` | 291 | Chuẩn hóa JSON Schema 10 pha cho Gemini/CloudCode Function Calling |
| **MITM Fast-Pipe** | `src/mitm/mitmServer.ts` | 839 | TLS SNI động, DNS bypass cache (Stale-While-Revalidate), Pipeline A/B, Native IDE Fallback |
| | `src/mitm/certManager.ts` | 869 | Sinh Root CA & Leaf Cert RSA-2048, combined CA bundle, Keychain sync, tiêm & gỡ IDE settings |
| | `src/mitm/dnsManager.ts` | 168 | Quản lý block `/etc/hosts` đa OS + auto-rollback khi tiến trình thoát |
| | `src/mitm/portForwardManager.ts` | 64 | Sinh lệnh chuyển hướng cổng `443 -> 8443` (`pfctl` / `netsh` / `iptables`) |
| **Web Session & CDP** | `src/services/geminiWebClient.ts` | 252 | Giao tiếp `gemini.google.com` qua Cookie, `SAPISIDHASH`, `SNlM0e`, `f.req` 102 slots, parse `wrb.fr` |
| | `src/services/webAuthAutomator.ts` | 1,180 | Điều khiển Chromium qua CDP (native WS + HTTP Upgrade fallback), cách ly profile, chống nhiễm chéo email |
| **Providers & Telemetry** | `src/services/externalProviders.ts` | 287 | Danh mục & quản lý 14+ external OpenAI-compatible providers |
| | `src/usage/tracker.ts` | 266 | Lazy Proxy tracker, ghi log token, live traffic 3.5s/4s, tính `tokensPerSecond` cửa sổ 10s |
| **Network & Daemon** | `src/services/proxyDetector.ts` | 150 | Đọc `scutil --proxy`, quét TCP 7 cổng proxy, đo latency HTTP `CONNECT` |
| | `src/services/tunnelManager.ts` | 154 | LAN IP, Tailscale peers, Cloudflare Quick Tunnel (`trycloudflare.com`) |
| | `src/services/daemon.ts` | 747 | Quản lý daemon PID/log, auto-start 3 OS, CI/CD-gated self-update kèm auto-backup |
| **Web Frontend** | `public/index.html`, `css/*`, `js/*` | 10,731 | SPA thuần Vanilla JS + Chart.js (không build step), 11 tab quản trị, Command Palette `Cmd+K` |
| **Kiểm thử** | `tests/*.test.ts` | 12 file | Unit/integration tests cho CertManager, Daemon, FallbackSqlite, MITM, ModelFallback, PortForward, Rotator, SmartRouter, SQLite, Storage, UI, WebAuth |

---

## 2. Hệ Thống Lưu Trữ, Mã Hóa & Sao Lưu Dữ Liệu

### 2.1. Mã Hóa Cấp Tệp AES-256-GCM (`src/auth/storage.ts`)
- **Khóa chính (Master Key):** 32 bytes ngẫu nhiên (`crypto.randomBytes(32)`) lưu tại `~/.switch-google/master.key` với quyền hạn hệ thống `0o600`.
- **Thuật toán mã hóa:** `aes-256-gcm` với IV ngẫu nhiên 12 bytes cho mỗi lần ghi (`crypto.randomBytes(12)`), sinh chuỗi lưu trữ định dạng:
  ```text
  <iv_hex>:<authTag_hex>:<ciphertext_hex>
  ```
- **Chính sách Cache RAM:** `memCache` giữ bản giải mã trong **2,000 ms** để tránh giải mã lặp liên tục dưới tải cao; tự vô hiệu hóa mỗi khi ghi/nhập dữ liệu.
- **Chuẩn hóa dữ liệu nhạy cảm khi Export:** Hỗ trợ 2 chế độ sao lưu:
  - **JSON thường (`/api/backup/export`)** và **JSON mã hóa mật khẩu (`/api/backup/export-encrypted`)**.
  - **SQLite binary dump (`/api/backup/sqlite`)**: Trước khi khôi phục (restore), hệ thống tự động tạo snapshot dự phòng có tiền tố `auto-pre-restore-sqlite` vào `~/.switch-google/backups/` để chống mất dữ liệu.

### 2.2. Dual-Engine SQLite & Cơ Chế Tự Fallback (`src/storage/sqliteStorage.ts`)
- **Engine ưu tiên:** `node:sqlite` (`DatabaseSync` tích hợp từ Node.js >= 22.5.0), lưu tại `~/.switch-google/switch_google.sqlite`.
- **Engine dự phòng (`FallbackSqliteDb`):** Tự động kích hoạt khi chạy trên Node < 22.5.0 hoặc khi biến môi trường `TEST_FALLBACK_SQLITE` được bật; ánh xạ toàn bộ thao tác lưu trữ sang tệp JSON tương thích ngược (`.fallback.bak`) mà không làm vỡ API phía trên.
- **Lược đồ 5 bảng chính:**
  1. `profiles`: Thông tin tài khoản (`name`, `email`, `type`, `tokens`/`apiKey`/`cookies` mã hóa, cờ `isBlockedAntigravity`, `isExpired`, thông tin gói cước).
  2. `virtual_keys`: Các khóa API ảo cấp cho client nội bộ (`id`, `name`, `key`, `createdAt`, trạng thái kích hoạt).
  3. `model_combos`: Tổ hợp model kèm chiến lược định tuyến (`priority` hoặc `smart-routing`), danh sách model và `activeModel`.
  4. `settings`: Cặp key-value lưu `RotationConfig`, `direct_link_model`, cấu hình External Providers, Service Subscriptions, cấu hình fallback.
  5. `usage_logs`: Nhật ký sử dụng token theo từng request (`timestamp`, `account`, `model`, `promptTokens`, `completionTokens`, `totalTokens`, `latencyMs`, `status`).

---

## 3. Xác Thực Đa Nguồn & Quản Lý Profile

### 3.1. 4 Loại Profile Được Hỗ Trợ
| Loại (`ProfileType`) | Cơ chế kết nối upstream | Đặc điểm |
| :--- | :--- | :--- |
| `oauth` | Google CloudCode (`daily-cloudcode-pa.googleapis.com`) | OAuth2 offline access + auto refresh token |
| `token` | Google CloudCode | Nhập trực tiếp Access Token / Refresh Token hoặc import từ Keychain |
| `api_key` | Google Generative Language API (`generativelanguage.googleapis.com`) | API Key chính thức từ Google AI Studio |
| `web_session` | Gemini Web (`gemini.google.com`) | Dùng Session Cookies + `SNlM0e` + `SAPISIDHASH` (dự phòng khi bị chặn Antigravity) |

### 3.2. Thuật Toán OAuth2 & Làm Mới Token 2 Tầng (`src/auth/oauth.ts`)
1. **Interactive Loopback Flow:**
   - Khởi tạo HTTP server cục bộ tạm thời tại `http://localhost:8910/oauth2callback` với timeout **120 giây**.
   - Yêu cầu `access_type: 'offline'` và `prompt: 'select_account consent'` với các scope: `userinfo.email`, `userinfo.profile`, `openid`, `cloud-platform`, `cclog`, `experimentsandconfigs`.
2. **Thuật Toán Refresh Token Dự Phòng 2 Tầng:**
   - **Tầng 1:** Thử làm mới bằng OAuth Client chính (Antigravity Client).
   - **Tầng 2:** Nếu thất bại, tự động thử lại bằng OAuth Client phụ (Gemini CLI Client).
   - **An toàn suy thoái:** Nếu cả 2 tầng lỗi mạng/tạm thời nhưng vẫn còn `access_token` cũ, giữ lại token hiện tại thay vì xóa trắng phiên.

### 3.3. Token Cache RAM & Tích Hợp OS Keychain (`src/profiles/manager.ts`)
- **Công thức thời hạn Cache RAM (`tokenCache`):**
  ```ts
  cacheUntil = Math.min(expiry_date - 180_000, now + 60_000)
  ```
  Tránh đọc/giải mã đĩa ở mọi request, đồng thời luôn làm mới trước khi token thực sự hết hạn ít nhất 3 phút.
- **Tích hợp Keychain (macOS & Windows):**
  - Đọc/nhập phiên Antigravity từ macOS Keychain (`import-antigravity`) hoặc Windows Credential Manager (`CredRead` / `CredWrite` / `CredFree` qua P/Invoke).
  - Hỗ trợ sao lưu (backup) trước khi tiêm (inject) phiên active vào Keychain và khôi phục nguyên bản khi tắt MITM.

---

## 4. Thuật Toán Xoay Vòng Tài Khoản, Cân Bằng Tải & Phòng Vệ Lưu Lượng (`AccountRotator`)

Cài đặt trong `src/profiles/rotator.ts` (736 dòng).

### 4.1. Bộ Lọc Tài Khoản Khả Dụng 2 Tầng (`getAvailableAccounts`)
Mỗi tài khoản chỉ vượt qua bộ lọc `filterValid` khi thỏa đồng thời 6 điều kiện:
1. Không nằm trong `disabledProfiles` (cổng không bị tắt thủ công).
2. Nếu là `web_session`: không có cờ `isExpired`.
3. Không bị đánh dấu `isBanned`.
4. Nếu là `oauth`: không bị cờ `isBlockedAntigravity`.
5. Không đang trong thời gian nghỉ (`cooldownUntil <= now`).
6. `quotaTracker.getHealthScore(name) > 0`.

**Thứ tự ưu tiên nhóm cổng:**
1. **Tầng 1 (Direct API tốc độ cao):** Chỉ xoay vòng trong nhóm `oauth | token | api_key`.
2. **Tầng 2 (Web Session dự phòng):** Chỉ kích hoạt khi toàn bộ nhóm Direct API cạn hoặc bị chặn.
3. **Tầng 3 (Emergency Re-open):** Nếu mọi tài khoản Direct API đều đang cooldown tạm thời (chưa bị ban), mở lại danh sách Direct API không bị ban để tránh sập dịch vụ hoàn toàn.

### 4.2. 4 Chiến Lược Xoay Vòng (`RotationStrategy`)
Trước khi chọn tài khoản mới, hệ thống kiểm tra **Turn Management** (giao nhiều lượt liên tiếp cho cùng một tài khoản nếu `requestsPerTurn > 1`, và tài khoản hiện tại chưa vượt `requestsPerTurn` cũng như `tokensPerTurn`). Khi kết thúc lượt hoặc tài khoản bị cooldown/ban, thuật toán chạy theo chiến lược đã chọn:

1. **`least-traffic` (Cân bằng tải theo lưu lượng):**
   - Sắp xếp tăng dần theo **3 khóa phụ**:
     1. `tierDiff` (`0` cho Direct API, `1` cho `web_session`).
     2. Tổng token đã tiêu thụ (`usage.tokensByAccount[a] - usage.tokensByAccount[b]`).
     3. Thời điểm dùng gần nhất (`lastUsedAt` nhỏ hơn — nghỉ lâu hơn — được chọn trước).
2. **`round-robin` (Xoay vòng thông minh theo Quota Health):**
   - Sắp xếp danh sách khả dụng theo `quotaTracker.getHealthScore` **giảm dần**.
   - Dùng con trỏ vòng `currentIndex = (currentIndex + 1) % sortedByHealth.length`.
3. **`fallback` (Dự phòng theo thứ tự ưu tiên):**
   - Luôn chọn phần tử đầu tiên khả dụng (`availableNames[0]`), chỉ chuyển sang cổng sau khi cổng trước gặp lỗi/cooldown/hết quota.
4. **`fixed` (Cố định 1 tài khoản):**
   - Luôn bám `activeProfileName` nếu khả dụng; chỉ fallback sang `availableNames[0]` khi tài khoản cố định không khả dụng.

### 4.3. Rate-Limit Guard (Bảo Vệ Lưu Lượng Mềm)
Được cấu hình qua `RotationConfig`: `safeGuardEnabled`, `maxConcurrentPerAccount` (mặc định `1`), `maxRpmPerAccount` (mặc định `12`), `minPacingSeconds` (mặc định `3`).

- **Kiểm tra 3 điều kiện bảo vệ (`getAccountGuardStatus`):**
  1. `concurrency`: `inFlightCounts.get(profile) >= maxConcurrentPerAccount` (chống gọi song song vào cùng 1 tài khoản).
  2. `rpm`: Đếm số timestamp trong cửa sổ trượt **60 giây** (`recentRequestTimestamps`); chặn mềm nếu `rpmCount >= maxRpmPerAccount`.
  3. `pacing`: Chặn mềm nếu `now - lastUsedAt < minPacingSeconds * 1000`.
- **Cơ chế xếp hạng mềm (`applySafeGuardOrder`):**
  - Ưu tiên tuyệt đối các tài khoản chưa chạm ngưỡng (`unguarded`).
  - Nếu toàn bộ tài khoản đều đang ở ngưỡng mềm: **không drop request**, mà sắp xếp theo `(inFlight tăng dần, lastUsedAt tăng dần)` để chọn tài khoản rảnh nhất và nghỉ lâu nhất.

### 4.4. Exponential Backoff + Full Jitter & Soft Circuit Breaker
1. **Exponential Backoff with Full Jitter (khi cooldown chung không truyền thời lượng):**
   $$\text{delay} = \min\left(300,\; \text{round}\left(20 \times 1.5^{\min(\text{failedRequests},\, 4)} + \text{randInt}(5, 14)\right)\right) \text{ (giây)}$$
   Giúp triệt tiêu hiệu ứng *Thundering Herd* khi nhiều tài khoản hết cooldown cùng lúc.
2. **Soft Circuit Breaker cho lỗi HTTP 429 liên tiếp (`executeWithFailover`):**
   - Tăng bộ đếm `consecutive429s` mỗi lần tài khoản gặp 429; reset về `0` ngay khi gọi thành công.
   - Thời gian cooldown lũy thừa:
     $$\text{cooldown}_{429} = \min\left(300,\; 60 \times 2^{\text{count}_{429} - 1}\right) \Rightarrow 60\text{s} \rightarrow 120\text{s} \rightarrow 240\text{s} \rightarrow 300\text{s}$$
3. **Fail-Fast cho Third-Party Quota (ví dụ Claude quota trên CloudCode):**
   - Nếu `status === 429` và lỗi chứa `Third-party quota reached`: đặt cooldown `60s` và tăng `thirdPartyQuotaCount`.
   - Khi **2 tài khoản liên tiếp** cùng báo hết third-party quota: **ngắt sớm (< 0.8s)** thay vì thử hết toàn bộ pool, để tầng trên lập tức chuyển sang model Gemini dự phòng.
4. **Phân loại xử lý lỗi theo HTTP Status:**
   - **403 (TOS / Restricted):** `markBanned` (cooldown 24h) + đánh dấu `isBlockedAntigravity`; **không** tự mở cửa sổ Chrome bất ngờ giữa request.
   - **302 trên `web_session` (Cookie hết hạn):** Phạt cooldown dài **30 phút** để không làm chậm các request kế tiếp.
   - **404 (Model không khả dụng trên tài khoản):** Cooldown ngắn, giải phóng `currentTurnAccount` và chuyển tài khoản tiếp theo.

### 4.5. Background Token Pre-Warmer
- Chu kỳ chạy ngầm mỗi **60 giây** (`.unref()` để không giữ tiến trình Node sống khi tắt server).
- Tự động quét danh sách profile `oauth`/`token`: nếu `expiry_date - now < 5 phút`, chủ động làm mới token trước khi có request thực tế, giữ độ trễ TTFT thấp.

---

## 5. Thuật Toán Theo Dõi Hạn Mức & Chấm Điểm Sức Khỏe (`QuotaTracker`)

Cài đặt trong `src/services/quotaTracker.ts` (99 dòng).

- **Trạng thái mỗi tài khoản:** `remainingFraction` (từ `0.0` đến `1.0`), `resetTimeMs`, `isThrottled`, `lastChecked`.
- **Ngưỡng bóp băng thông:** `isThrottled = remainingFraction <= 0.02`.
- **Tự động phục hồi (Auto-Recovery):** Khi truy vấn sức khỏe hoặc trạng thái mà `now >= resetTimeMs`, hệ thống tự động gỡ cờ `isThrottled` và khôi phục `remainingFraction = 0.5` để đưa tài khoản trở lại vòng xoay thử nghiệm.
- **Công thức Health Score (0 – 100):**
  $$\text{HealthScore}(p) = \begin{cases} 80 & \text{nếu chưa có dữ liệu quota} \\ 0 & \text{nếu } \text{isThrottled} \land \text{now} < \text{resetTimeMs} \\ \text{round}(\text{remainingFraction} \times 100) & \text{ngược lại} \end{cases}$$

---

## 6. Thuật Toán Định Tuyến Thông Minh (`SmartRouter`)

Cài đặt trong `src/services/smartRouter.ts` (329 dòng).

### 6.1. Phân Tích Độ Phức Tạp Ngữ Nghĩa (`calculateComplexity`)
Thuật toán chỉ trích xuất **tin nhắn `user` cuối cùng** (nếu có wrapper phòng chat nhóm chứa `"New messages in this thread since your last turn"`, chỉ phân tích phần nội dung mới sau mốc này) để tránh bị nhiễu bởi lịch sử cũ.

**Bảng tính điểm (`score`) theo Cụm Ý Định (Intent Clusters):**

| Điều kiện khớp | Điểm cộng | Ý nghĩa |
| :--- | :---: | :--- |
| Khớp đồng thời cả `REASONING_PLANNING_PATTERNS` và `CODE_PATTERNS` | `+55` | Phân tích dự án / kiến trúc / lập kế hoạch & code logic cao |
| Chỉ khớp `REASONING_PLANNING_PATTERNS` (suy luận, root cause, tradeoff, thiết kế hệ thống...) | `+40` | Suy luận sâu / lập kế hoạch |
| Khớp >= 2 nhóm trong `CODE_PATTERNS` (code block ```` ``` ````, cú pháp hàm/lớp, từ khóa kỹ thuật/bug/security) | `+45` | Code nâng cao / debug phức tạp |
| Khớp đúng 1 nhóm trong `CODE_PATTERNS` | `+25` | Có từ khóa kỹ thuật đơn lẻ |
| **Context-Aware Multi-Turn:** `score < 35`, tin nhắn ngắn `< 70` ký tự khớp `FOLLOWUP_ACTION_PATTERN` (*"ok", "sửa đi", "làm tiếp", "triển khai"...*) và 4 tin nhắn trước đó có hoạt động `tool` / `tool_calls` / code block / reasoning | `+35` | Giữ nguyên model mạnh trong luồng hội thoại kỹ thuật tiếp nối |
| **Vòng lặp Tool liên hoàn:** 6 tin nhắn gần nhất có `>= 3` tin nhắn `tool` / `tool_calls` và có khớp code/plan | `+15` | Đang trong chuỗi agent thực thi công cụ liên hoàn |
| Độ dài prompt `> 2000` ký tự | `+25` | Yêu cầu dài / ngữ cảnh nặng |
| Độ dài prompt `> 700` ký tự (và `<= 2000`) | `+15` | Yêu cầu chi tiết |
| Có danh sách `tools` gửi kèm **VÀ** `score >= 25` **VÀ** (`length >= 80` hoặc `codeMatches >= 2` hoặc `planMatches > 0`) | `+15` | Chỉ cộng điểm tools khi thực sự có tính kỹ thuật, tránh đẩy nhầm câu chào ngắn lên model nặng |

- **Ngưỡng quyết định:** `isComplex = (score >= 35)`.

### 6.2. Thuật Toán Đo Độ Trễ Động EWMA & Phạt Lỗi Liên Tiếp
Mỗi khi một model trả về kết quả (thành công hoặc lỗi), `recordModelOutcome` cập nhật số liệu với thời gian sống **TTL = 15 phút** (`METRIC_TTL_MS`):

- **Cập nhật EWMA (Exponentially Weighted Moving Average) khi thành công:**
  $$\text{clamped} = \text{clamp}(\text{latencyMs},\; 50,\; 60000)$$
  $$\text{EWMA}_{\text{new}} = \text{round}\left(0.35 \times \text{clamped} + 0.65 \times \text{EWMA}_{\text{prev}}\right)$$
  Đồng thời đặt lại `consecutiveErrors = 0`.
- **Điểm điều chỉnh hiệu năng (`getModelLatencyAdjustment`):**
  - **Phạt lỗi liên tiếp:** `consecutiveErrors >= 2` $\rightarrow$ **`-45`**; `consecutiveErrors === 1` $\rightarrow$ **`-18`**.
  - **Thưởng/Phạt độ trễ EWMA:**
    - `<= 1,500 ms` $\rightarrow$ **`+10`**
    - `<= 3,000 ms` $\rightarrow$ **`+5`**
    - `>= 8,000 ms` $\rightarrow$ **`-10`**
    - `>= 15,000 ms` $\rightarrow$ **`-20`**

### 6.3. Xếp Hạng & Ưu Tiên Model (`prioritizeModels`)
1. Phân tách danh sách model đầu vào thành 3 nhóm độc lập: `fastModels` (`flash`, `haiku`, `nano`, `turbo`, `\bmini\b` — tránh khớp nhầm chuỗi `gemini`), `smartModels` (`neon`, `hydrogen`, `carbon`, `argon`, `pro`, `sonnet`, `opus`, `r1`, `reasoning`, `thinking`, `o1`, `o3`, `claude`), và `neutralModels`.
2. Tính điểm xếp hạng cho từng nhóm:
   - **Smart Tier Base Score:** `neon-high` (115) > `hydrogen-high` (110) > `carbon-high / neon-medium` (105) > `neon / hydrogen / carbon` (100) > `sonnet-5-5-high / 3-7-sonnet` (95) > `argon-high / thinking / opus / r1` (90) > `pro / sonnet / o1 / o3 / deepseek-r1 / qwen-max` (80) > mặc định (50).
   - **Fast Tier Base Score:** `gemini-3-flash` (110) > `3.5-flash(-lite)` (105) > `2.5-flash` (95) > `flash / haiku / mini / turbo / preview:free` (85) > mặc định (50).
   - **Tổng điểm:** `FinalScore = BaseScore + LatencyAndErrorAdjustment`.
3. Ghép chuỗi ưu tiên cuối cùng:
   - Nếu `isComplex === true`: `[...smartModels, ...neutralModels, ...fastModels]`.
   - Nếu `isComplex === false`: `[...fastModels, ...neutralModels, ...smartModels]`.
4. **Trace Ring Buffer:** Lưu tối đa **100 bản ghi** (`MAX_TRACES`) phục vụ tab *Smart-Routing Inspector & Simulator* trên Web UI.

---

## 7. Thuật Toán Chuẩn Hóa Model & Chuỗi Dự Phòng (`ModelFallbackManager`)

Cài đặt trong `src/services/modelFallback.ts` (178 dòng).

### 7.1. Chuẩn Hóa Alias & Ánh Xạ Upstream
- **Ánh xạ tên hiển thị & tên upstream (`resolveUpstreamModel`):**
  - `claude-3-7-sonnet` / `claude-3-5-sonnet` / `claude-sonnet` $\rightarrow$ `claude-sonnet-5-5-high`
  - `claude-3-opus` / `claude-opus` $\rightarrow$ `claude-opus-5-5-high`
  - `gemini-3.8-flash(-high)` / `gemini-flash` / `flash` $\rightarrow$ `gemini-3-flash`
  - `gemini-4-argon(-high)` / `gemini-3.8-pro` / `gemini-pro` / `gpt-4o` / `gpt-4` / `deepseek*` $\rightarrow$ `gemini-4-neon-high`
- **Ánh xạ sang Official Gemini API (`resolveGenerativeLanguageModel`):**
  - Nhóm `flash` $\rightarrow$ `gemini-2.5-flash`
  - Nhóm `pro / sonnet / neon / hydrogen / carbon / argon / opus` $\rightarrow$ `gemini-2.5-pro`

### 7.2. Xây Dựng Chuỗi Fallback 2 Tầng
1. **Tra bảng tĩnh `DEFAULT_MODEL_FALLBACKS`:** Ví dụ:
   - `gemini-3-flash` $\rightarrow$ `['gemini-3-flash', 'gemini-3.5-flash-lite', 'gemini-4-neon-high']`
   - `gemini-4-neon-high` $\rightarrow$ `['gemini-4-neon-high', 'gemini-4-hydrogen-high', 'gemini-3-flash']`
   - `claude-sonnet-5-5-high` $\rightarrow$ `['claude-sonnet-5-5-high', 'gemini-4-neon-high', 'gemini-3-flash']`
2. **Heuristic theo họ model (nếu không có trong bảng tĩnh):** Tự động nhận diện theo từ khóa (`flash`, `neon/hydrogen/carbon/pro/gpt`, `claude/sonnet/opus`) để tạo chuỗi dự phòng phù hợp.
3. **Khử trùng lặp theo Upstream Model:** Trước khi thử lần lượt, loại bỏ các tên model khác nhau nhưng cùng ánh xạ về 1 upstream model duy nhất để không tốn thời gian thử trùng.
4. **Global Exhausted Models Cache (TTL 15 phút):** Khi một model cạn quota (`429` / `QUOTA_EXHAUSTED`) trên toàn bộ pool, model đó bị đẩy xuống cuối danh sách ưu tiên trong 15 phút để các request kế tiếp không mất 3–4 giây thử lại vô ích.

---

## 8. OpenAI-Compatible Gateway & Pipeline Chuyển Đổi Giao Thức (`openaiAdapter` + `schemaCleaner`)

Cài đặt trong `src/server/openaiAdapter.ts` (1,365 dòng) và `src/server/schemaCleaner.ts` (291 dòng).

### 8.1. Thuật Toán Nén Ngữ Cảnh An Toàn Cho Tool Calls (`compactMessagesWindow`)
Nhằm giảm độ trễ TTFT trên các chuỗi hội thoại agent dài (có thể bật/tắt qua `SG_ENABLE_CONTEXT_COMPACT=0`):
1. **Điều kiện kích hoạt:** Số tin nhắn `> 15` VÀ (`messages.length > 25` HOẶC tổng độ dài văn bản `> 80,000` ký tự ~ 20k–25k tokens).
2. **Chiến lược cắt giữ cấu trúc:**
   - Giữ toàn bộ tin nhắn `role === 'system'`.
   - Giữ tin nhắn `user` đầu tiên (`headMsgs`, chứa mục tiêu & ngữ cảnh dự án).
   - Giữ tối đa `maxNonSystem` (mặc định `40`) tin nhắn cuối cùng (`tailMsgs`).
3. **Bảo toàn cặp Tool Call / Tool Result (Anti-Orphan Backtracking):**
   - Lùi điểm cắt `tailStart` về trước nếu phần tử tại `tailStart` là `role === 'tool'` hoặc `assistant` có `tool_calls`, đảm bảo tuyệt đối không để lại `functionResponse` mồ côi gây lỗi HTTP 400 từ Gemini API.

### 8.2. Pipeline Làm Sạch JSON Schema 10 Pha (`cleanJSONSchemaForAntigravity`)
Gemini/CloudCode Function Calling từ chối nhiều từ khóa JSON Schema Draft-07/2020-12 mà các agent OpenAI/MCP gửi tới. `schemaCleaner.ts` thực thi tuần tự 10 pha trên bản sao sâu (deep clone):

1. `convertConstToEnum`: Chuyển `const: v` thành `enum: [v]`.
2. `convertEnumValuesToStrings`: Ép mọi phần tử `enum` sang `STRING` (gán `type: 'STRING'` nếu thiếu).
3. `flattenAnyOfOneOf`: Loại bỏ nhánh `null`, chọn nhánh giàu thông tin nhất theo thang điểm `selectBest` (`object` > `array` > kiểu nguyên thủy không null) rồi gộp vào node cha.
4. `mergeAllOf`: Hợp nhất `properties` và `required` của các schema con trong `allOf`.
5. `flattenTypeArrays`: Chuyển `type: ["string", "null"]` thành 1 kiểu viết hoa chuẩn Gemini (`OBJECT`, `ARRAY`, `STRING`, `NUMBER`, `INTEGER`, `BOOLEAN`).
6. `ensureObjectType`: Gán `type: 'OBJECT'` nếu có `properties` mà thiếu `type`.
7. `ensureArrayItems`: Đảm bảo mọi `ARRAY` đều có `items` hợp lệ (mặc định `{ type: 'STRING' }`).
8. `removeUnsupported`: Xóa sạch tập từ khóa không được hỗ trợ (`additionalProperties`, `propertyNames`, `patternProperties`, `enumDescriptions`, `anyOf`, `oneOf`, `allOf`, `not`, các khóa `x-*`...), đồng thời **bảo vệ** các khóa nằm bên trong từ điển `properties` thực của người dùng.
9. `cleanupRequired`: Xóa các tên trường trong `required` không tồn tại trong `properties`.
10. `addPlaceholders` & `enforceTypeConstraints`: Bổ sung trường placeholder `{ reason: { type: 'STRING' } }` cho `OBJECT` rỗng, ép viết hoa `type`, xóa `properties`/`required` trên kiểu không phải `OBJECT` và xóa `items` trên kiểu không phải `ARRAY`.

### 8.3. Chuyển Đổi Hai Chiều OpenAI $\leftrightarrow$ Gemini & Streaming SSE
- **Xác thực Virtual API Key:** Kiểm tra Bearer token đối chiếu bảng `virtual_keys` (nếu có cấu hình) hoặc cho phép truy cập nội bộ.
- **Chuyển đổi Request:** Ánh xạ `messages` (bao gồm `tool_calls` $\leftrightarrow$ `functionCall`, `role: 'tool'` $\leftrightarrow$ `functionResponse` kèm map `tool_call_id -> functionName`), `tools` $\rightarrow$ `functionDeclarations`, `tool_choice`.
- **Chuyển đổi Response (Streaming SSE & Non-Streaming):**
  - Phân tách rõ phần suy luận (`thought === true` $\rightarrow$ `reasoning_content`) với nội dung chính (`content`), tránh nhầm lẫn khi upstream đính kèm `thoughtSignature` trên text thường.
  - Fallback an toàn (non-streaming): nếu `content` rỗng và không có `tool_calls` nhưng có `reasoning_content`, tự động chuyển sang `content` để client không nhận câu trả lời trống.
  - Chuẩn hóa đếm token (`extractUsageTokens`): cộng cả `thoughtsTokenCount` vào `completionTokens` để thống kê phản ánh đúng chi phí suy luận.
  - Chuẩn hóa `finish_reason` (`mapGeminiFinishReason`): `tool_calls`, `length` (`MAX_TOKENS`), `content_filter` (`SAFETY`/`RECITATION`/`BLOCKLIST`), `stop`.
  - Chuẩn hóa HTTP Header (`sanitizeHeaderValue`): NFD normalize + bỏ dấu tiếng Việt + lọc ký tự ngoài ASCII (`0x20–0x7E`) tránh crash Node `ERR_INVALID_CHAR` trên các header `X-Account-Used`, `X-Model-Used`, `X-Fallback-Provider`.
- **Cascading Multi-Provider Fallback:** Nếu toàn bộ pool tài khoản Google và chuỗi model dự phòng đều thất bại, tự động duyệt qua danh sách External Providers có đánh dấu fallback (`ExternalProviderManager.getActiveFallbackProviders`) để trả kết quả liên tục.

---

## 9. Hệ Thống MITM Zero-Translation Fast-Pipe (Direct Link IDE)

Cài đặt trong `src/mitm/{mitmServer,certManager,dnsManager,portForwardManager}.ts`.

### 9.1. Kiến Trúc Tách 2 Pipeline (`MitmServer`)
Thay vì dịch giao thức giữa IDE và Google, MITM Server vận hành theo cơ chế **Zero-Translation Fast-Pipe** với `https.Agent({ keepAlive: true, maxSockets: 50 })`:

- **Pipeline A — Management & Auth Passthrough (`handleManagementRequest`):**
  - Áp dụng cho các endpoint quản trị (`/v1internal:loadCodeAssist`, `fetchUserInfo`, `fetchAvailableModels`, `listExperiments`, `retrieveUserQuota`, `recordFeedback`) và mọi endpoint không phải generation.
  - Passthrough **100% raw body**, sử dụng **token cố định** (`resolveStableManagementAuthHeader`: ưu tiên Active Profile loại `oauth`/`token` không bị chặn -> tài khoản hợp lệ đầu tiên -> giữ nguyên header gốc của IDE) để tránh lỗi lệch danh tính phiên IDE.
- **Pipeline B — AI Generation Fast-Pipe (`handleGenerationRequest`):**
  - Áp dụng cho `streamGenerateContent` và `generateContent`.
  - Chạy `resolveGenerationModelCandidates` (lọc qua `isCloudCodeNativeModel` để loại bỏ 100% model bên thứ 3): hỗ trợ chế độ `ide-default` (giữ nguyên model của IDE ở vị trí 0), `smart-routing`, `combo:<id>`, hoặc override 1 model cố định.
  - Kết hợp `AccountRotator` failover, hỗ trợ failover tự động khi gặp 404, và **Chốt cứu sinh cuối cùng (Native IDE Session Fallback)**: nếu toàn bộ pool gặp sự cố, cho phép passthrough bằng phiên gốc của chính IDE để người dùng không bị đứt mạch làm việc.
  - Chuẩn hóa lỗi về định dạng **Google RPC Error (`formatGoogleRpcError`)** để IDE hiển thị đúng mã trạng thái (`INVALID_ARGUMENT`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `RESOURCE_EXHAUSTED`,...).

### 9.2. Thuật Toán Upstream DNS Bypass & Stale-While-Revalidate (`createUpstreamLookup`)
Vì `/etc/hosts` đã trỏ `daily-cloudcode-pa.googleapis.com` về `127.0.0.1`, MITM Server **không thể** dùng DNS hệ điều hành để gọi ngược lên Google (sẽ tạo vòng lặp vô hạn).
- Dùng `dns.Resolver` độc lập trỏ trực tiếp tới `['8.8.8.8', '1.1.1.1', '8.8.4.4']`.
- Cache danh sách IPv4 với **TTL = 300 giây** (`DNS_CACHE_TTL_MS`).
- **Random Load-Spreading:** Chọn ngẫu nhiên 1 IP trong danh sách phân giải mỗi kết nối.
- **Stale-While-Revalidate:** Khi bản ghi cache hết hạn nhưng vẫn còn IP cũ, trả ngay IP cũ (0 ms block) và âm thầm làm mới cache ở nền.

### 9.3. Quản Lý Chứng Chỉ TLS Động & Khôi Phục Nguyên Bản (`CertManager`, `DnsManager`, `PortForwardManager`)
1. **Dynamic SNI Certificate Generation (`CertManager`):**
   - Sinh Root CA RSA-2048 thời hạn **10 năm** (`~/.config/switch-google/mitm/rootCA.{key,crt}`).
   - Sinh Leaf Certificate theo tên miền đích khi handshake TLS (`SNICallback`), cache `tls.SecureContext` trong RAM (`certCache`).
   - Kiểm tra đồng bộ vân tay SHA-1/SHA-256 giữa file trên đĩa và OS Keychain (`checkKeychainSyncStatus` / `syncRootCAToKeychain`).
   - Tạo `combined-ca-bundle.pem` (CA hệ thống + Root CA cục bộ) để tương thích Node/Electron/Go.
   - Chỉ tiêm cài đặt IDE (`antigravity.caCertificates`, `geminicodeassist.agent.additionalTrustedCertificates`, `http.proxyStrictSSL`) và Keychain **sau khi** `server.listen()` thành công; luôn lưu backup `antigravity-settings-backup.json` để khôi phục 100% nguyên bản (`/api/mitm/restore`).
2. **Quản Lý `/etc/hosts` (`DnsManager`):**
   - Bao bọc mục chuyển hướng trong khối `# BEGIN SWITCH-GOOGLE MITM` ... `# END SWITCH-GOOGLE MITM`.
   - Đăng ký `registerExitRollback()` tự dọn dẹp khi tiến trình thoát.
3. **Chuyển Hướng Cổng 443 $\rightarrow$ 8443 Đa OS (`PortForwardManager`):**
   - **macOS:** `pfctl` sử dụng anchor riêng `com.apple/switchgoogle` trên `lo0` (khi tắt chỉ cần xả anchor này mà không ảnh hưởng luật firewall hệ thống).
   - **Windows:** `netsh interface portproxy` qua PowerShell Administrator.
   - **Linux:** `iptables -t nat` trên cả `PREROUTING` và `OUTPUT` (`-o lo`).

---

## 10. Driver Gemini Web Session & Tự Động Hóa Trình Duyệt CDP

### 10.1. Giao Thức Gemini Web (`src/services/geminiWebClient.ts`)
- **Chữ ký `SAPISIDHASH`:** Trích `SAPISID` / `__Secure-1PAPISID` / `__Secure-3PAPISID` từ cookie và băm:
  $$\text{Authorization} = \text{"SAPISIDHASH "} + \text{unix\_sec} + \text{"\_"} + \text{SHA1}(\text{unix\_sec} + \text{" "} + \text{sapisid} + \text{" https://gemini.google.com"})$$
- **Chống tràn Header (`requestWithLargeHeader`):** Mở rộng `maxHeaderSize = 64 KB` trên `https.request` (timeout 60s) để tránh lỗi `UND_ERR_HEADERS_OVERFLOW` do Google trả về nhiều `Set-Cookie`.
- **Trích xuất CSRF Token (`SNlM0e`) & Build Label (`cfb2h`):** GET `/app`, parse regex và cache theo cookie trong **1 giờ**.
- **Đóng gói `f.req` (102-slot RPC array):** Điền prompt, ngôn ngữ `vi`, UUID phiên, cờ thinking/model (`isPro`: slot 17 = `[[0]]`, slot 79 = `2`; Flash: slot 17 = `[[4]]`, slot 79 = `1`), gửi POST tới `/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate`.
- **Bộ giải mã phản hồi 3 tầng (`parseGeminiWebResponse`):**
  1. Bỏ tiền tố chống XSSI `)]}'`, quét regex các khối `wrb.fr` và giải mã JSON lồng 2 lớp lấy `inner[4][0][1][0]`.
  2. Fallback 1: Trích xuất theo khối mã phản hồi `rc_*`.
  3. Fallback 2: Duyệt parse JSON từng dòng tìm phần tử `wrb.fr`.

### 10.2. Tự Động Bắt Cookie Bằng Chromium CDP (`src/services/webAuthAutomator.ts`)
- **Tự dò trình duyệt đa OS (`findChromiumExecutable`):** Quét Chrome, Chromium, Edge, Brave, Arc trên macOS/Windows/Linux kèm fallback `which`/`where`.
- **Cô lập thư mục Profile bền vững (`getIsolatedAuthProfileDir`):** Tạo thư mục profile riêng theo từng email đích (giữ lại sau khi đóng để duy trì trust score, tránh bị Google hỏi xác minh lại liên tục), đồng thời xử lý đúng quyền sở hữu UID/GID desktop user (`resolveDesktopUserExec`) nếu daemon chạy dưới quyền khác.
- **Cổng CDP động & Đọc `DevToolsActivePort`:** Lấy cổng trống ngẫu nhiên (`getFreePort`), đọc chính xác port/WebSocket URL từ tệp `DevToolsActivePort` do Chromium xuất ra, kết hợp dự phòng thăm dò HTTP JSON endpoint.
- **CDP WebSocket Client tương thích đa phiên bản Node (`connectCdp`):** Dùng `globalThis.WebSocket` nếu có; tự động chuyển sang **cài đặt WebSocket thuần qua HTTP Upgrade (RFC 6455)** cho môi trường Node 20.x.
- **Cơ chế Polling & Chống Nhiễm Chéo Email:**
  - Trích cookie qua `Storage.getCookies` (fallback `Network.getAllCookies` và Page Target) kết hợp đọc trực tiếp `SNlM0e` và email từ DOM/tab Gemini.
  - **Chống nhiễm chéo (`evaluateCapturedEmailMatch`):** Nếu đang nâng cấp cho tài khoản A mà người dùng vô tình đăng nhập tài khoản B trên cửa sổ trình duyệt, hệ thống phát hiện lệch email và từ chối ghi đè cookie sang tài khoản A.
- **Dọn dẹp tiến trình mồ côi (`cleanupOrphanAuthChrome`):** Tự tìm và dọn các tiến trình Chrome CDP bị kẹt từ lần crash trước; đóng sạch bằng lệnh CDP `Browser.close` khi hủy phiên.

---

## 11. Hệ Sinh Thái External Providers (Multi-Provider Routing & Failover)

Cài đặt trong `src/services/externalProviders.ts` (287 dòng).

Hỗ trợ quản lý, kiểm tra kết nối (`/api/providers/test`), tự quét danh sách model (`/v1/models`) và định tuyến trực tiếp (`ext:<provider_id>`) hoặc làm nguồn **Cascading Fallback** cho **14 nhà cung cấp OpenAI-compatible** cấu hình sẵn (cộng thêm khả năng thêm nhà cung cấp tùy chỉnh):

| ID Provider | Tên hiển thị | Base URL | Nhóm |
| :--- | :--- | :--- | :--- |
| `lm_studio_local` | LM Studio / Local Server | `http://localhost:1234/v1` | Local Offline |
| `ollama_local` | Ollama Local | `http://localhost:11434/v1` | Local Offline |
| `google_ai_studio` | Google AI Studio (OpenAI Direct) | `https://generativelanguage.googleapis.com/v1beta/openai` | Official Cloud API |
| `cerebras` | Cerebras Cloud | `https://api.cerebras.ai/v1` | Official Cloud API |
| `groq` | Groq Cloud | `https://api.groq.com/openai/v1` | Official Cloud API |
| `deepseek` | DeepSeek Official API | `https://api.deepseek.com/v1` | Official Cloud API |
| `mistral_ai` | Mistral AI Official | `https://api.mistral.ai/v1` | Official Cloud API |
| `together_ai` | Together AI | `https://api.together.xyz/v1` | Official Cloud API |
| `siliconflow` | SiliconFlow | `https://api.siliconflow.cn/v1` | Official Cloud API |
| `github_models` | GitHub Models / Azure AI | `https://models.inference.ai.azure.com` | Official Cloud API |
| `glm_zhipu` | GLM / ZhipuAI BigModel | `https://open.bigmodel.cn/api/paas/v4` | Official Cloud API |
| `openrouter` | OpenRouter.ai | `https://openrouter.ai/api/v1` | Aggregator |
| `kiro_ai` | Kiro AI | `https://api.kiro.ai/v1` | External Cloud |
| `opencode_free` | OpenCode Free | `https://free.opencode.ai/v1` | Community Free |

---

## 12. Theo Dõi Sử Dụng Token & Telemetry Thời Gian Thực (`UsageTracker`)

Cài đặt trong `src/usage/tracker.ts` (266 dòng).

- **Lazy Singleton Proxy:** Xuất `usageTracker` qua `Proxy` khởi tạo lười để không mở kết nối SQLite ngay tại thời điểm `import` (hữu ích cho unit test và CLI nhẹ).
- **Ghi nhận lưu lượng:** Lưu `promptTokens`, `completionTokens` (bao gồm cả thinking tokens), `totalTokens`, `account`, `model`, `latencyMs`, `status` vào bảng `usage_logs` của SQLite.
- **Thuật toán tính thông lượng tức thời (`tokensPerSecond`):** Cộng dồn tổng token của các bản ghi phát sinh trong cửa sổ trượt **10 giây gần nhất** chia cho 10.
- **Live Traffic Indicator:** Theo dõi trạng thái truyền dữ liệu thời gian thực (cho hiệu ứng cáp sáng SVG trên giao diện Switch); tự động tắt sau **3.5 giây** im lặng với mốc cắt cứng **4 giây**.
- **Cache thống kê (`statsCache`):** Lưu đệm kết quả tổng hợp theo từng khung thời gian (`timeframe`), chỉ vô hiệu hóa khi có bản ghi mới hoặc xóa log.

---

## 13. Mạng, Phát Hiện Proxy & Kết Nối Đa Thiết Bị (`ProxyDetector` & `TunnelManager`)

### 13.1. Tự Động Dò Proxy Cục Bộ (`src/services/proxyDetector.ts`)
1. Đọc cấu hình proxy hệ thống trên macOS qua `scutil --proxy`.
2. Quét TCP song song (timeout **400 ms**/cổng) trên 7 cổng proxy phổ biến: `7890` (Clash), `7897` (Clash Verge), `10808` / `10809` (v2ray/xray), `20171` (v2rayA), `6152` (Surge), `1087` (Shadowsocks).
3. Đo độ trễ thực tế bằng cách gửi yêu cầu HTTP `CONNECT daily-cloudcode-pa.googleapis.com:443` qua proxy (timeout **2,500 ms**).

### 13.2. Kết Nối Từ Xa & Đa Thiết Bị (`src/services/tunnelManager.ts`)
- **LAN Discovery:** Tự động dò địa chỉ IPv4 nội bộ để xuất URL gateway mạng LAN (`http://<LAN_IP>:1909/v1`).
- **Tailscale Mesh VPN:** Gọi `tailscale status --json` trích xuất IP Tailscale của máy chủ và danh sách các thiết bị (peers) đang trực tuyến.
- **Cloudflare Quick Tunnel:** Bật/tắt tiến trình `cloudflared tunnel --url http://localhost:<port>` và bắt URL công khai `https://*.trycloudflare.com` từ stderr (timeout **15 giây**).

---

## 14. Daemon Đa Nền Tảng & Cơ Chế Tự Cập Nhật CI-Gated (`DaemonManager`)

Cài đặt trong `src/services/daemon.ts` (747 dòng).

### 14.1. Quản Lý Tiến Trình Ngầm & Khởi Động Cùng OS
- Quản lý PID tại `~/.switch-google/daemon.pid`, ghi log tách biệt `daemon.log` và `daemon.err.log`.
- Hỗ trợ cài/gỡ chế độ tự khởi động (auto-start) bản địa cho 3 hệ điều hành:
  - **macOS:** LaunchAgent `.plist` trong `~/Library/LaunchAgents/`.
  - **Windows:** Tệp VBScript (`.vbs`) chạy ẩn không hiện cửa sổ CMD trong thư mục Startup.
  - **Linux:** `systemd --user` service unit (`~/.config/systemd/user/`).

### 14.2. Thuật Toán Tự Cập Nhật Có Bộ Lọc CI/CD (`performSelfUpdate`)
1. **Kiểm tra phiên bản & CI/CD Quality Gate:** Kiểm tra commit mới trên nhánh remote GitHub và xác minh trạng thái workflow CI/CD phải **PASS** mới cho phép tải về (ngăn tự động nâng cấp lên bản đang lỗi build/test).
2. **Sao lưu an toàn trước khi cập nhật:** Tự động sao chép dữ liệu hiện tại vào `~/.switch-google/backups/pre_update_<timestamp>`.
3. **Nâng cấp & Bàn giao cổng không đứt quãng:** Chạy `git pull && npm install && npm run build`, sau đó đóng HTTP server hiện tại để bàn giao cổng và gọi `performSelfRestart(port)` khởi chạy phiên bản mới.

---

## 15. Giao Diện CLI & Web Dashboard (UniFi OS Studio) & Bản Đồ REST API

### 15.1. 11 Phân Hệ Của Web Dashboard (`public/`)
Giao diện thiết kế theo phong cách **UniFi OS Studio** (Dark Studio mặc định + Light Mode, SPA thuần Vanilla JS + Chart.js, hỗ trợ Command Palette `Cmd+K` / `Ctrl+K`):

1. **Switch & Định Tuyến (`switch-view.js`):** Khung 1U Switch mô phỏng các cổng tài khoản (`P01..Pn`), dây cáp SVG phát sáng theo live traffic, thanh 4 chỉ số telemetry (Pool Health, TPS + sparkline, Latency, 24h Volume), chọn nhanh 4 chiến lược, chỉnh `Req/lượt`, `Tok/lượt`, bật/tắt `Bảo vệ lưu lượng`, Ping hàng loạt, Port Inspector.
2. **Phân Tích Token (`analytics-view.js`):** Biểu đồ Chart.js theo ngày/tuần/tháng, nhật ký Audit Logs chi tiết và chức năng dọn log.
3. **Quota Model (`analytics-view.js`):** Bảng theo dõi hạn mức RPM/TPM/Health Score từng cổng và từng họ model, có bộ lọc nhanh.
4. **Model Combos (`management-view.js`):** Tạo/sửa/xóa tổ hợp model, chọn preset thông minh, chuyển đổi chiến lược `priority` / `smart-routing`, kích hoạt combo mặc định cho toàn hệ thống.
5. **Smart-Routing Inspector & Simulator (`management-view.js`):** Xem 100 trace định tuyến gần nhất, biểu đồ topology định tuyến và hộp giả lập prompt (`/api/smart-routing/simulate`) để kiểm tra điểm phức tạp & model sẽ được chọn trước khi gọi thật.
6. **Virtual API Keys (`management-view.js`):** Tạo, sao chép và thu hồi khóa API ảo cho các client bên ngoài.
7. **Dịch Vụ AI — Multi-Providers (`providers-view.js`):** Bật/tắt, nhập API key, quét model, test kết nối trực tiếp và xem lệnh `curl` mẫu cho 14+ nhà cung cấp AI ngoài.
8. **Gói Đăng Ký & Thời Hạn (`subscriptions-view.js`):** Quản lý gói cước (Pro/Ultra/External), ngày hết hạn, đồng bộ trạng thái gói từ Google, lọc theo dịch vụ.
9. **Kết Nối Đa Thiết Bị (`management-view.js`):** Hiển thị địa chỉ LAN, Tailscale Mesh, bật/tắt Cloudflare Quick Tunnel và cấu hình Proxy cục bộ.
10. **Tích Hợp & Direct Link (`management-view.js`):** Quản lý MITM Server (bật/tắt, chọn model Direct Link, kiểm tra trạng thái chứng chỉ/Keychain/DNS/Port Forward, sao chép lệnh 1-click Admin trên Windows/macOS, nút khôi phục nguyên bản 100%) và snippet tích hợp cho Cursor, Cline, Hermes, cURL.
11. **Hệ Thống & Sao Lưu (`management-view.js`):** Xuất/nhập backup JSON (thường & mã hóa), xuất/nhập SQLite nhị phân, quản lý Local Snapshots, kiểm tra phiên bản, bật/tắt Auto-Update CI/CD, quản lý Daemon & Auto-Start.

### 15.2. Nhóm 91 REST API Endpoints (`src/server/api.ts`)
- **OpenAI Gateway (`/v1`):** `GET /v1/models`, `POST /v1/chat/completions`.
- **Switch & Rotation:** `/api/status`, `/api/ports`, `/api/ports/ping`, `/api/ports/toggle`, `/api/strategy`, `/api/rotation/config`, `/api/rotator/reset-bans`, `/api/switch`, `/api/token`, `/api/token/:profile`, `/api/proxy`.
- **Profile & Auth:** `/api/profiles`, `/api/profiles/apikey`, `/api/profiles/token`, `/api/profiles/cookie`, `/api/login`, `/api/login/web` (+ `/status`, `/cancel`), `/api/profiles/:profile/{check-antigravity,upgrade-web,set-cookies,subscription}`, `/api/auto-recover`.
- **Smart Routing, Combos & Fallback:** `/api/combos` (CRUD, `/presets/seed`, `/active`, `/:id/models`, `/:id/select-model`, `/:id/activate`), `/api/settings/fallback`, `/api/smart-routing/{traces,simulate}`.
- **Providers, Keys & Subscriptions:** `/api/providers` (CRUD + `/test`), `/api/models/available`, `/api/keys`, `/api/subscriptions` (CRUD + `/sync`).
- **Telemetry & Quota:** `/api/usage/{realtime,stats,logs}`, `/api/analytics/summary`, `/api/quota/status`.
- **Network & MITM:** `/api/network/{status,proxies,cloudflare/toggle}`, `/api/mitm/{status,model,cert/sync,restore,toggle}`.
- **Backup & System:** `/api/backup/{export,import,export-encrypted,import-encrypted,snapshots,sqlite}`, `/api/system/{version,reload,restart,daemon,daemon/autostart,update,update/config,update/check-now}`.

---

## 16. Phân Tích Rủi Ro TOS & Điểm Nghẽn Kiến Trúc Hiện Tại

Đối chiếu trực tiếp từ mã nguồn (`src/auth/oauth.ts`, `src/server/openaiAdapter.ts`, `src/mitm/mitmServer.ts`, `src/profiles/rotator.ts`):

1. **Nguyên nhân gốc của việc khóa tài khoản (403 / Ban):**
   - Tầng gọi Google OAuth/Token gửi trực tiếp tới endpoint nội bộ **`https://daily-cloudcode-pa.googleapis.com/v1internal:*`** với OAuth client của ứng dụng chính thức (kèm header giả lập `User-Agent: antigravity/cli/...` và `project: 'aicode-consumers'`).
   - Khi phục vụ bot/agent bên thứ 3 (nhiều tool calls liên hoàn, context hàng trăm nghìn ký tự) và xoay vòng nhiều tài khoản consumer trên cùng 1 máy/IP, hệ thống chống lạm dụng phía server phát hiện bất thường ở tầng danh tính/hành vi — **các cơ chế Rate-Limit Guard hay Jitter Backoff chỉ xử lý được quá tải 429, không ngăn được khóa tài khoản do vi phạm TOS**.
2. **Tài sản kiến trúc hợp pháp đã có sẵn trong chính `switch-google` để chuyển dịch bền vững:**
   - Dự án **đã cài đặt sẵn** đầy đủ hạ tầng **OpenAI Gateway + SmartRouter (EWMA + phân loại độ phức tạp) + Context Compactor (`compactMessagesWindow`) + 14 External Providers** (bao gồm `google_ai_studio` dùng endpoint chính thức `generativelanguage.googleapis.com`, `lm_studio_local`, `ollama_local`, `groq`, `cerebras`, `deepseek`, `openrouter`, `github_models`...) và profile loại `api_key` chính thức.
   - Hướng phát triển an toàn và bền vững là **vô hiệu hóa nhánh proxy endpoint nội bộ cho bot bên thứ 3**, định tuyến lưu lượng sang **Official APIs (`api_key` / `google_ai_studio`) + Hybrid Local LLM (`lm_studio_local`) + Multi-Provider Failover**, kết hợp tinh chỉnh chặt hơn tầng nén ngữ cảnh (`compactMessagesWindow`) và cắt gọn kết quả tool để tối ưu chi phí token.
