# Sundaram Broadband — Multi-Tenant Remote Router Support Platform

A full-stack **Remote Router Support & Customer Self-Care Platform** built for **Sundaram Broadband** and white-label partner ISPs. Technicians generate a one-time 6-digit support code from the web portal and remotely manage customer home Wi-Fi routers / ONUs **even when the customer's broadband WAN link is offline** (by automatically routing tunnel traffic over Mobile Data while keeping Wi-Fi bound to the local LAN router).

**Current Stable Release:** Customer App **v1.5.0** (`versionCode 10`, `targetSdk 36`, `minSdk 24`) · Server **v1.0.0** (`Node.js` + `Express` + `ws`) · **Branches:** [`main`](https://github.com/RanitMandal/ISP_Support_App/tree/main) / [`stable`](https://github.com/RanitMandal/ISP_Support_App/tree/stable) (Production) · [`testing`](https://github.com/RanitMandal/ISP_Support_App/tree/testing) (`v1.6.0-test` Beta)

---

## Stable Downloads (v1.5.0 · Android `versionCode 10`)

Verified signed production binaries and clean server update package (see [`SHA256SUMS.txt`](./releases/v1.5.0/SHA256SUMS.txt)):

| Package | Version | Size | Direct GitHub Download | SHA-256 |
| :--- | :--- | :---: | :--- | :--- |
| **Android App (APK)** | `v1.5.0` (`vc 10`) | `2.41 MB` | [Download APK](https://github.com/RanitMandal/ISP_Support_App/raw/stable/releases/v1.5.0/My-Sundaram-v1.5.0-vc10.apk) | `f0b72326...8098a3f16` |
| **Google Play Bundle (AAB)** | `v1.5.0` (`vc 10`) | `3.23 MB` | [Download AAB](https://github.com/RanitMandal/ISP_Support_App/raw/stable/releases/v1.5.0/My-Sundaram-v1.5.0-vc10.aab) | `32102b3b...c7b51abf5` |
| **Relay Server Update (ZIP)** | `v1.5.0` (`srv 1.0.0`) | `412 KB` | [Download ZIP](https://github.com/RanitMandal/ISP_Support_App/raw/stable/releases/v1.5.0/sundaram-relay-server-v1.5.0.zip) | `ec9188da...f4521efe376` |

> **Checksum Verification:** All 3 files match [`releases/v1.5.0/SHA256SUMS.txt`](./releases/v1.5.0/SHA256SUMS.txt). The server update archive contains `src/`, `public/`, `test/`, `scripts/`, `package.json`, `package-lock.json`, `.env.example`, and `SECURITY_HARDENING.md` with **zero secrets, `data/`, or `node_modules/`**.

---

## Screenshots — Stable Release v1.5.0

### Customer Android App (`My Sundaram v1.5.0`, `versionCode 10`)
| Home & Live Server Status | 6-Digit Code Entry | User Consent Prompt | Active Tunnel & Live Log |
| :---: | :---: | :---: | :---: |
| ![Home v1.5.0](./screenshots/v1.5.0/app-home-v1.5.0.png) | ![Code Entry v1.5.0](./screenshots/v1.5.0/app-code-entry-v1.5.0.png) | ![Consent v1.5.0](./screenshots/v1.5.0/app-consent-v1.5.0.png) | ![Active Tunnel v1.5.0](./screenshots/v1.5.0/app-active-tunnel-v1.5.0.png) |

### Technician Web Panel & Relay Server (`v1.5.0`)
| Staff Login (`/panel/login.html`) | Live Dashboard (`/panel/remote`) |
| :---: | :---: |
| ![Server Login v1.5.0](./screenshots/v1.5.0/server-login-v1.5.0.png) | ![Server Dashboard v1.5.0](./screenshots/v1.5.0/server-dashboard-v1.5.0.png) |

| Callback Support Queue (`Requests`) | Session History & CSV Export |
| :---: | :---: |
| ![Server Requests v1.5.0](./screenshots/v1.5.0/server-requests-v1.5.0.png) | ![Server History v1.5.0](./screenshots/v1.5.0/server-history-v1.5.0.png) |

---

## Core Architecture

```
+-----------------------------------------------------------------------------+
|  Technician Browser (/panel/remote)                                         |
|  Auth (Super Admin / Admin / Staff) · 1-Code = 1-Token · Telemetry · Photos |
+------------------------------------+----------------------------------------+
                                     | HTTPS + WSS
                                     v
+-----------------------------------------------------------------------------+
|  Node.js Relay Server (server/)                                             |
|  - Dual-Mode Router Reverse Proxy (/r/<code>/* & rx-xxxx.domain.com)        |
|  - Lossless GB2312/latin1 byte proxy + AJAX shim guard + header stripping   |
|  - Multi-Tenant RBAC, Scrypt Auth, Rate Limits, Persistent Session History  |
+------------------------------------+----------------------------------------+
                                     | WSS (/ws/phone) via Mobile Data or Wi-Fi
                                     v
+-----------------------------------------------------------------------------+
|  My Sundaram Android App (android-app/)                                     |
|  - ConnectivityManager Split Networking (Wi-Fi -> LAN Router, Cell -> Relay)|
|  - Hardened RFC1918 LAN Target Lock + DoH DNS Fallback (EndpointVault)      |
|  - Self-Care / Speedtest WebView, Auto Troubleshooter, ONU Photo, EN/BN/HI  |
+------------------------------------+----------------------------------------+
                                     | Local HTTP/HTTPS on LAN
                                     v
                        Customer Home Router / ONU
```

---

## Features Implemented

### 1. Relay Server & Technician Web Portal (`server/`)
- **3-Tier Multi-Tenant Control & Token Economy (`server/src/auth.js`):**
  - **Super Admin:** Manage Reseller Admins, Staff accounts, token balances/recharges, and full per-tenant white-label branding.
  - **Admin (Reseller Company):** Create Staff technicians, transfer tokens from/to own balance (zero-sum accounting), and update own customer outage/maintenance banner.
  - **Staff (Technician):** Generate isolated 6-digit session codes (`1 code = 1 token`, refunded when freed unused) and manage assigned router sessions.
- **Extended White-Label Branding (`PATCH /api/users/:username`, `PATCH /api/branding/notice`, `GET /api/app-config`):**
  - Per-company name, custom PNG/JPG/WebP logo, Support Phone (`+919932978787`), Support WhatsApp (`919932978787`), Speedtest URL (`https://sundaram.speedtestcustom.com/`), Self-Care URL (`https://selfcare.sundarambroadband.co.in`), Plans URL, TV & OTT URL, and live **Outage / Notice Banner**.
- **Lossless Dual-Mode Router Proxy (`server/src/proxyHandler.js`):**
  - Preserves raw GB2312 / ISO-8859-1 router HTML bytes cleanly without UTF-8 mojibake (compatible with GX Titanium / Realtek / Boa / ZTE / TP-Link router firmwares).
  - Rewrites HTML/CSS/JS URLs and `Set-Cookie` paths while skipping `<script>` shim injection on XHR/AJAX fragments and stripping Cloudflare / panel session headers.
- **Diagnostics, Multi-Router Switcher & ONU Photos (`server/src/sessionStore.js`):**
  - Shows customer Wi-Fi signal strength (`dBm` + quality), band (`2.4 / 5 / 6 GHz`), link speed (`Mbps`), and gateway packet loss (`%`).
  - Displays discovered secondary LAN routers on the same `/24` subnet with live target switching (`POST /api/sessions/:code/target-router`).
  - Receives temporary JPEG/PNG ONU/router LED photos uploaded during sessions (`GET /api/sessions/:code/photo/:index`).
- **WhatsApp 1-Tap Deep Links, Support Queue & Persistent History:**
  - Web panel includes one-click **WhatsApp** & **Copy link** buttons pointing to `/open/:code` (`mysundaram://open?code=XXXXXX`), live **Customer Support Requests** (`POST /api/tickets` -> `GET /api/tickets` -> 1-click `Issue Code`), auto-detected router vendor pill (`routerBrand`), **`+15m` Extend Session** (`POST /api/sessions/:code/extend`), browser connect chime toggle, and searchable session history + OWASP formula-safe CSV export + daily automatic non-secret backups (`server/src/backup.js`).

### 2. Customer Android App — *My Sundaram* (`android-app/`)
- **Live AnyDesk / UltraViewer Server Status Bar (`MainActivity.kt`, `NetworkUtils.kt`):** Top-bar connection strip continuously monitors reachability & latency to the support server (`ONLINE` pulsing green / `CHECKING` amber / `OFFLINE` red) with automatic 14-second foreground heartbeat, active transport label (`Wi-Fi`, `Mobile Data`, or `Wi-Fi + Mobile Data`), remembered reseller logo continuity, and configurable **App Update Banner** (`/api/app-config`).
- **Offline-Router Support (Split Networking):** Uses Android `ConnectivityManager.NetworkCallback` to keep Wi-Fi active for local router traffic while simultaneously bringing up Cellular Mobile Data to reach the support relay server.
- **Radio Telemetry, Live Signal Meter & Request Callback (`NetworkUtils.kt`, `MainActivity.kt`):**
  - Measures connected Wi-Fi SSID (optional Prominent Disclosure Location prompt), signal RSSI (`dBm`) & band, gateway latency (`ms`), 4-probe gateway packet loss (`%`), `/24` secondary LAN router discovery, a room-by-room **Live Wi-Fi Signal Meter**, **Auto Fix Check**, and direct **Request Callback / Support Ticket** submission.
- **Built-in Customer Self-Care & Speedtest (`WebPortalActivity.kt`):**
  - HTTPS-only in-app WebView (strictly blocks `http://`, `file://`, `content://`, `javascript:` schemes) for **Speed Test**, **Pay Bill / Self-Care**, **Fiber Plans**, and **TV & OTT**.
  - Direct **Call Support** (`ACTION_DIAL`, no `CALL_PHONE` permission) and **Refer / New Connection** inquiry via WhatsApp.
- **Router / ONU LED Photo Upload:**
  - Lets customers capture a photo via the system camera chooser (`ActivityResultContracts.TakePicturePreview()`) or pick an existing image (`GetContent`) and sends a compressed (`<= 640px` JPEG) snapshot to the technician — without declaring `CAMERA` permission.
- **3-Language Switcher (`AppStrings.kt`) & Dynamic Notice Banner:**
  - Instant top-bar toggle between **English (`EN`)**, **বাংলা (`বাং`)**, and **हिन्दी (`हिं`)**, plus live outage/maintenance notice synced from `/api/app-config`.

---

## Security Architecture

- **Authentication & RBAC:** Per-user random salt `scrypt` password hashes, HMAC-SHA256 cookies with `pwVersion` invalidation on password reset, `httpOnly`/`SameSite=Lax` cookies, login brute-force lockout, and strict tenant boundary checks (`403` cross-tenant isolation).
- **Proxy & SSRF Protection:** Both Android client and relay server restrict tunnel forwarding strictly to RFC1918 private LAN IPv4 addresses (`10.x.x.x`, `192.168.x.x`, `172.16-31.x.x`), sanitize relative URL paths (`..` / `//` / `@` / control characters blocked), enforce origin checks on mutating APIs, and block proxied router requests from calling panel APIs (`/api/*`, `/panel/*`).
- **Transport & Endpoint Protection:** Relay endpoint hostname in `EndpointVault.kt` is XOR-encoded at rest (not plaintext in manifest/resources), enforces TLS, and includes CloudFlare (`1.1.1.1`) / Google (`8.8.8.8`) DoH fallback resolution on cellular/restricted ISP DNS networks.
- **Abuse & DDoS Mitigations:** Per-IP HTTP & 6-digit code brute-force rate limiters, bounded request/WebSocket/photo payloads, Slowloris timeouts (`headersTimeout`, `requestTimeout`), bounded rate-limiter maps, and CSV formula prefixing (`'=`, `'+`, `'-`, `'@`).

---

## Project Structure

```text
ISP/
├── README.md
├── .gitignore
├── PLAY_STORE_CHECKLIST.md
├── releases/v1.5.0/                 # Downloadable signed APK, Play Store AAB, Server ZIP & SHA-256
├── screenshots/v1.5.0/              # Versioned Android App & Web Panel screenshots (v1.5.0)
├── play-store-assets/               # Brand graphics & 1080x2400 Play Store screenshots
├── server/
│   ├── package.json                   # Node.js >= 18 / 20 (express, ws)
│   ├── .env.example                   # Environment config template
│   ├── SECURITY_HARDENING.md          # Linux UFW / iptables / kernel DDoS hardening guide
│   ├── scripts/security-check.js      # Automated static & socket hardening self-check
│   ├── src/
│   │   ├── index.js                   # Express server, RBAC APIs, WS upgrade & history/CSV
│   │   ├── auth.js                    # 3-tier accounts, scrypt, tokens ledger & branding
│   │   ├── sessionStore.js            # In-memory sessions, photos & JSON history store
│   │   ├── ticketStore.js             # Callback requests & diagnostic ticket persistence
│   │   ├── backup.js                  # Daily automatic non-secret data backup
│   │   ├── proxyHandler.js            # Lossless GB2312/latin1 HTTP proxy & URL rewriter
│   │   ├── activityDetector.js        # Router action labeling for customer activity logs
│   │   └── mockRouter.js              # Built-in /demo-router for safe local testing
│   ├── public/                        # Technician web dashboard (index.html, login.html, privacy.html, app.js, styles.css)
│   └── test/
│       └── server.test.js             # End-to-end integration & security test suite (node --test)
└── android-app/
    ├── build.gradle.kts
    ├── settings.gradle.kts
    └── app/
        ├── build.gradle.kts           # v1.5.0 (versionCode 10), compileSdk/targetSdk 36
        ├── proguard-rules.pro
        └── src/
            ├── main/
            │   ├── AndroidManifest.xml
            │   ├── java/com/sundarambroadband/remote/
            │   │   ├── MainActivity.kt
            │   │   ├── TunnelService.kt
            │   │   ├── NetworkUtils.kt
            │   │   ├── EndpointVault.kt
            │   │   ├── WebPortalActivity.kt
            │   │   ├── AppStrings.kt
            │   │   └── SessionModels.kt
            │   └── res/               # Dark Material 3 layouts, EN/BN/HI assets & adaptive icons
            └── test/
                └── java/com/sundarambroadband/remote/
                    └── SecurityAndNetworkTest.kt
```

---

## Local Setup, Testing & Building

### 1. Run Relay Server & Test Suite
```powershell
cd server
Copy-Item .env.example .env   # Adjust ADMIN_USER / ADMIN_PASS / SESSION_SECRET before production
npm install
npm test                      # Runs node --test integration & security suite
npm start                     # Starts panel at http://localhost:3000/panel/remote
```

### 2. Build & Test Android App
Requires Android SDK (`compileSdk 36`), JDK 17+, and Gradle 8.9 (or Android Studio):
```powershell
cd android-app
gradle :app:testDebugUnitTest :app:assembleRelease :app:bundleRelease
```
> **Note on Release Signing:** Copy your private keystore to `android-app/keystore/sundaram-upload.jks` and configure `android-app/keystore.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`). Never commit keystore files or `keystore.properties` to Git.

---

## Production VPS Update Guide

When updating an existing Linux VPS without overwriting live users, tokens, session secret, or history:
1. Build a clean deployment zip containing `server/src/`, `server/public/`, `server/test/`, `server/package.json`, and `server/package-lock.json` (**exclude `server/data/` and `server/node_modules/`**).
2. Extract over the app directory on the VPS so existing `data/users.json`, `data/credit_ledger.json`, `data/session_history.json`, and `data/.session_secret` remain untouched.
3. Run `npm ci --omit=dev && npm test && pm2 restart sundaram-relay` (or restart your systemd service).

---

## Release Notes & Version History

Full version-by-version release notes (**Added**, **Changed**, **Upgraded**, **Removed**, **Security**, and **Verified** test/build records) are maintained in [`CHANGELOG.md`](./CHANGELOG.md).

- **Latest Release:** [`v1.5.0`](./CHANGELOG.md#v150--2026-11-27) — Customer Callback Tickets, Router Vendor Auto-Detect, `+15m` Session Extend, Sound Chime, Live Wi-Fi Signal Meter, Pulsing Dot, Searchable History, Daily Non-Secret Backup, & DDoS/Security Test Suite.
- **Previous Releases:** [`v1.4.1`](./CHANGELOG.md#v141--2026-11-27) (UI Overhaul + AnyDesk-style Server Status Bar) · [`v1.4.0`](./CHANGELOG.md#v140--2026-11-27) (Multi-Tenant Platform + Self-Care + Diagnostics + Deep Links).
