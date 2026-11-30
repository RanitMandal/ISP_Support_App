# Release Notes & Changelog — Sundaram Broadband Remote Support Platform

All notable additions, changes, upgrades, removals, security fixes, and verification results for the **Relay Server (`server/`)**, **Technician Web Panel (`server/public/`)**, and **My Sundaram Android App (`android-app/`)** are maintained in this file.

- Repository: `https://github.com/RanitMandal/ISP_Support_App`
- Categories used per release: **Added** · **Changed** · **Upgraded** · **Removed** · **Security** · **Verified**

---

## Release Summary

| Version | Android `versionCode` | Commit | Key Highlights |
| :--- | :---: | :---: | :--- |
| **[v1.6.0](#v160--2026-11-28)** | `11` | `v1.6.0` | Double Router & Cross-Subnet ONU Support (Custom `IP[:Port]` / `https://` + Live Wi-Fi Switch Rebind), Mobile Wi-Fi Scan + Built-In Speedtest + Mobile Signal Fetcher (`Field Scans`), Connected By Tech Display Name, DDoS/Security Self-Check & Hardening |
| **[v1.5.0](#v150--2026-11-27)** | `10` | `3656412` | Customer Callback Tickets, Router Brand Auto-Detect, `+15m` Session Extend, Connect Sound Alert, Live Signal Meter, Pulsing Dot, History Search, Daily Non-Secret Backup, DDoS/Security Test Suite |
| **[v1.4.1](#v141--2026-11-27)** | `9` | `26b7c1e` | AnyDesk / UltraViewer Live Server Connection Bar + 14s Heartbeat, Dark-Slate Hero Card & 2x2 Vector Icon Tiles UI Overhaul, Removed Cluttered 8-Button Home Grid |
| **[v1.4.0](#v140--2026-11-27)** | `8` | `5d799de` | Multi-Tenant 3-Tier Server & Panel, Extended White-Label Branding & Notice Banner, Self-Care/Speedtest In-App Portal, ONU Photo Upload, Multi-Router Auto-Discovery, 3-Language UI (`EN`/`বাং`/`हिं`), Deep Links (`/open/:code`), Persistent History & CSV Export |

---

## [Unreleased]

### Added
- *(Track upcoming additions here.)*

### Changed
- *(Track upcoming behavior changes here.)*

### Upgraded
- *(Track upcoming SDK/dependency upgrades here.)*

### Removed
- *(Track deprecated components here.)*

---

## [v1.6.0] — 2026-11-28 (Testing / Beta Branch)

**Git Branch:** `testing` · **Tag:** `v1.6.0-test` · **Android:** `v1.6.0` (`versionCode 11`) · **Server:** `v1.0.0`

**Testing / Beta Downloads:**
- Android Signed APK: [`My-Sundaram-v1.6.0-test-vc11.apk`](https://github.com/RanitMandal/ISP_Support_App/raw/testing/releases/v1.6.0-test/My-Sundaram-v1.6.0-test-vc11.apk) (`2,538,874` bytes)
- Google Play Bundle AAB: [`My-Sundaram-v1.6.0-test-vc11.aab`](https://github.com/RanitMandal/ISP_Support_App/raw/testing/releases/v1.6.0-test/My-Sundaram-v1.6.0-test-vc11.aab) (`3,422,522` bytes)
- Relay Server Update ZIP: [`sundaram-relay-server-v1.6.0-test.zip`](https://github.com/RanitMandal/ISP_Support_App/raw/testing/releases/v1.6.0-test/sundaram-relay-server-v1.6.0-test.zip) (`440,039` bytes)
- SHA-256 Checksums: [`releases/v1.6.0-test/SHA256SUMS.txt`](./releases/v1.6.0-test/SHA256SUMS.txt)
- Screenshots: [`screenshots/v1.6.0-test/`](./screenshots/v1.6.0-test/) (App + Server Web Panel)

### Added
- **Double Router & Cross-Subnet ONU Support (Case 1 & Case 2):**
  - Expanded `NetworkUtils.discoverSecondaryRouters()` in [`NetworkUtils.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/NetworkUtils.kt) to probe same-`/24` octets (`1, 2, 10, 50, 100, 254`) and common cross-subnet ONU gateways (`192.168.1.1`, `192.168.0.1`, `192.168.100.1`, `192.168.10.1`, `192.168.2.1`, `10.0.0.1`) across ports `80`, `443`, and `8080`.
  - Added live mid-session Wi-Fi switch monitoring (`registerWifiSwitchMonitor()` -> `meta_update`) and LAN-scoped HTTPS/custom port forwarding (`buildWifiClientForTarget()`, `lockedRouterPort`, `lockedRouterScheme`) in [`TunnelService.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/TunnelService.kt).
  - Updated `POST /api/sessions/:code/target-router`, [`server/src/sessionStore.js`](./server/src/sessionStore.js), and Connected cards in [`server/public/app.js`](./server/public/app.js) with both auto-discovered dropdown and custom `IP[:Port]` / `https://IP[:Port]` target input (`switchCustomRouter()`).
- **Wi-Fi Scan, Built-In Speedtest Probe & Mobile Signal/Speed ISP Fetcher:**
  - Added `scanNearbyWifi()`, `frequencyToChannel()`, `classifyBandFromFreq()`, `normalizeNearbyScanEntries()`, `collectMobileRadioInfo()`, and `runSpeedProbe()` in [`NetworkUtils.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/NetworkUtils.kt) (zero new Android manifest permissions; no neighbor BSSID MACs captured; zero `READ_PHONE_STATE`).
  - Added in-app **"Wi-Fi Scan & Speed Fetcher"** (`showFieldFetcherDialog()` in [`MainActivity.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/MainActivity.kt)) reporting Wi-Fi speedtest (`Down/Up Mbps`, ping), Mobile Data signal (`dBm`, level, network type, speedtest), and nearby Wi-Fi channels to `POST /api/diagnostics-report`.
  - Added rate-limited relay speedtest endpoint (`GET`/`POST /api/speedtest-probe`, `<= 2 MB`, `25 req / 5 min / IP`) and persistent report store [`server/src/reportStore.js`](./server/src/reportStore.js) (`data/diagnostics_reports.json`, synced to daily [`server/src/backup.js`](./server/src/backup.js)) plus **Field Scans (`N`)** panel modal (`#btnReports`, `#reportsModal`) with tenant-isolated 1-click `Issue Code`.
- **Technician Display Name on Customer App (`Connected by "<Admin Portal Display Name>"`):**
  - Updated `GET /api/tunnel/validate/:code` in [`server/src/index.js`](./server/src/index.js) to return `techDisplayName`, rendered on the Consent bottom sheet (`#tvConsentTechName`) and active session card (`#tvActiveConnectedBy`) across `EN` / `বাং` / `हिं` in [`AppStrings.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/AppStrings.kt).
- **Opaque Encrypted Router Launch URLs (`/r/rx-.../`) & Configurable Portal Auto-Logout Session Timeout:**
  - Expanded [`server/src/sessionStore.js`](./server/src/sessionStore.js) `slug` to 64-bit random hex (`rx-<16-hex>`), and updated `buildRouterUrl()`, `/r/:code/*`, and `resolveFallbackSession()` in [`server/src/index.js`](./server/src/index.js) + [`server/public/app.js`](./server/public/app.js) so opening routers uses opaque `/r/rx-.../` URLs (hiding 6-digit support codes from URL bar/bookmarks) while retaining `/r/<code>/` compatibility.
  - Added per-user portal inactivity auto-logout (`sessionTimeoutMinutes`, `1–1440` min) in [`server/src/auth.js`](./server/src/auth.js) configurable by BOTH Admins (`Users & Tokens` create/edit `Session Timer` modal) and individual Users (`Account & Auto-Logout Timer` modal -> `PATCH /api/auth/session-timeout`; [`login.html`](./server/public/login.html) kept clean without a timer selector), with live topbar countdown pill, sliding `POST /api/auth/keepalive` on active input, strict server-side `sid` revocation on `/api/auth/logout`, and `/ws/panel` `4001` expiry enforcement.
- **Automated Static & Runtime Security Self-Check & VPS Hardening Guide:**
  - Added [`server/scripts/security-check.js`](./server/scripts/security-check.js) (`npm run security-check`) and [`server/SECURITY_HARDENING.md`](./server/SECURITY_HARDENING.md), plus expanded proxy path traversal, CRLF stripping, URL userinfo phishing, socket timeout, JSON zero-stack-leak, and invalid WebSocket upgrade tests.

### Changed
- Shared public form submission in [`MainActivity.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/MainActivity.kt) via `postPublicJson()`.
- Updated `APP_LATEST_VERSION_CODE` (`11`) and `APP_LATEST_VERSION_NAME` (`'1.6.0'`) defaults in [`server/src/index.js`](./server/src/index.js).
- Tightened `isSafeProxyTargetPath()` in [`server/src/proxyHandler.js`](./server/src/proxyHandler.js) and `sanitizeHttpsUrl()` / `NetworkUtils.isSafeHttpsUrl()` to block URL `user@host` credential spoofing and path traversal.

### Fixed
- **Mercusys (`AC12G`) & TP-Link Blank White Screen / Asset Loading Fixes:**
  - Upgraded [`server/src/proxyHandler.js`](./server/src/proxyHandler.js) to split HTML and `<script>` blocks via `rewriteHtmlSegment()` and `rewriteJsSegment()` (preventing unquoted HTML attribute regexes from corrupting inline JS regex literals, stripping `<meta http-equiv="Content-Security-Policy|X-Frame-Options">` and SRI `integrity="..."`, rewriting reverse-ordered `<meta content="..." http-equiv="refresh">`, inferring MIME types via `inferContentType()` for extension assets when `Content-Type` is missing/`octet-stream`/`text/plain`, stripping `x-content-type-options: nosniff`, and rewriting `ROUTER_DEFAULT_HOSTS_RE` such as `mwlogin.net`/`tplinkwifi.net`, `/web-static/...`, `{ url: "/" }`, and `location*` assignments).
  - Upgraded injected `__sbClientShim` to rewrite `ROUTER_DEFAULT_HOSTS_RE`, `outerHTML`, `data-url`/`data-href`, and CSS `url(/...)` in `rewriteHtmlFragment()`, using `routerScheme`/`routerPort` for upstream `Origin`/`Referer` headers, and added `Mercusys` to `detectRouterVendor()`.
  - Updated `app.get('/')` with `resolveFallbackSession()` in [`server/src/index.js`](./server/src/index.js) to pass `GET /` to fallback router proxying whenever an active session context exists (`Referer: .../r/<code>` or `sb_active_code` cookie).
  - Restricted `"Opened your router's admin page"` on `/` / `index.html` / `index.htm` in [`server/src/activityDetector.js`](./server/src/activityDetector.js) to `GET` requests so `POST /?code=...` Mercusys API traffic does not spam the activity log.
  - Configured `wifiClient` in `TunnelService.buildWifiClientForTarget()` ([`TunnelService.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/TunnelService.kt)) with `ConnectionPool(0, 1, TimeUnit.MILLISECONDS)`, `Dispatcher` (`maxRequests = 16`, `maxRequestsPerHost = 1`), `readTimeout = 18s`, `Connection: close`, `Accept-Encoding: identity`, `@` path allowance (`@2x` retina assets) with strict `username`/`password` emptiness verification, `try/catch` EOF byte-salvage inside `onResponse` (fixing embedded `httpd` off-by-1 `Content-Length` stalls), and automatic retry (`<= 3` attempts, `120ms` backoff on idempotent calls).
  - Hardened [`server/src/proxyHandler.js`](./server/src/proxyHandler.js), [`server/src/sessionStore.js`](./server/src/sessionStore.js), & [`server/src/index.js`](./server/src/index.js) with `<head>` wrapping before bare `<frameset>` tags, HTML body sniffing on extensionless endpoints (`/` / `/cgi`), `/cgi?...` & TP-Link asset rewriting, double-prefix deduplication (`/r/<id>/r/<id>/...`), `<meta name="referrer">` stripping, panel CSP/`X-Frame-Options` header cleanup on fallback routes, `X-Forwarded-Proto`/`cf-visitor` HTTPS scheme detection, live **Router HTTP Trace (`proxyTraces`)** inside the Activity modal, `Cache-Control: no-store` on `/panel` assets (`?v=1604` cache-busting), and WebSocket `snapshot` syncing for `sessionExpiresAt`.
  - Added cross-domain wildcard SSO launch handoff (`GET /panel/launch/:code` + 60s signed `?sb_launch=...` token, host-aware cookie `Domain` scoping in [`server/src/auth.js`](./server/src/auth.js)), `sanitizeBodyForRootDomain()` in wildcard root mode, and stripped `If-None-Match` / `If-Modified-Since` headers so browsers never receive stale `304` router assets.
  - Canonicalized forwarded router HTTP request headers to Title-Case (`Cookie`, `User-Agent`, `Referer`, `Origin`, `Accept`, `Content-Type`, etc.) in [`server/src/proxyHandler.js`](./server/src/proxyHandler.js) and [`TunnelService.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/TunnelService.kt) (`canonicalHttpHeaderName()`).
  - Short-circuited Cloudflare RUM/internal beacons (`/cdn-cgi/*`) with HTTP `204` locally in [`server/src/index.js`](./server/src/index.js) and [`server/src/proxyHandler.js`](./server/src/proxyHandler.js) so browser beacons never hit the router or trigger `502` errors.
  - Added raw `HTTP/1.0` over Wi-Fi socket fallback (`rawHttpFallbackOverWifi()` in [`TunnelService.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/TunnelService.kt)) when OkHttp rejects legacy embedded `httpd` responses (`Unexpected status line`), and prioritized `Router HTTP Trace` above Customer Activity in [`server/public/app.js`](./server/public/app.js) (`?v=1605` in [`server/public/index.html`](./server/public/index.html)).
  - Recovered `../` relative router paths from `/r/<slug>/` (e.g., `/r/web-static/...` in [`server/src/index.js`](./server/src/index.js) and root HTML/`__sbClientShim` in [`server/src/proxyHandler.js`](./server/src/proxyHandler.js)), expanded JS prefix matching (`/local`, `/oem`, `/su`, `/slp`), handled `<script type="text/html|template">`, normalized `/panel/*` `Referer` to `http://<router>/`, raised trace preview to `180` chars, raised `maxRequestsPerHost` to `4` in [`TunnelService.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/TunnelService.kt), and added incremental `Content-Length` / `Transfer-Encoding: chunked` decoding + minimal-header retry in `rawHttpFallbackOverWifi()`.
  - Organized portal header option bar into a clean two-tier bar (`topbar-main` status/account + `topbar-nav` actions/admin tools), prevented `Open router` button wrapping in [`server/public/styles.css`](./server/public/styles.css), bumped assets to `?v=1606`, and removed the session timeout field from [`server/public/login.html`](./server/public/login.html).

### Upgraded
- Bumped Android app to **`v1.6.0` (`versionCode 11`)** in [`android-app/app/build.gradle.kts`](./android-app/app/build.gradle.kts).

### Security
- Custom self-signed TLS trust for LAN HTTPS routers (`https://192.168.x.x`) in `TunnelService.buildWifiClientForTarget()` is strictly restricted to the Wi-Fi socket factory, explicit `expectedHost` hostname match, and `NetworkUtils.isPrivateLanIp()` verification; relay server communication via `EndpointVault` continues enforcing system certificate validation and DoH isolation.

### Verified
- `server`: `npm test` (`21/21` passing integration & security tests, covering Mercusys `AC12G`, `../` relative path recovery, `/panel` Referer normalization, TP-Link SPA/frameset, opaque `rx-*` URLs, Title-Case router headers, `/cdn-cgi/*` `204` short-circuit, cross-domain wildcard SSO launch, clean login page, and admin/user configurable session auto-logout) + `npm run security-check` (`SECURITY_CHECK_OK`).
- `android-app`: `:app:testDebugUnitTest` (`7/7` passing unit tests in `SecurityAndNetworkTest`), `:app:lintVitalRelease`, `:app:minifyReleaseWithR8`, `:app:bundleRelease`, and `:app:assembleRelease`.

---

## [v1.5.0] — 2026-11-27

**Git Tag:** `v1.5.0` · **Commit:** `3656412` · **Android:** `v1.5.0` (`versionCode 10`) · **Server:** `v1.0.0`

### Added
- **Customer Support & Callback Ticket Queue:**
  - Server module [`server/src/ticketStore.js`](./server/src/ticketStore.js) persisting tickets to `server/data/tickets.json` (max `300` entries with resolved-first FIFO eviction).
  - Public app ticket endpoint `POST /api/tickets` (with auto-attached Wi-Fi SSID, Router IP, Signal dBm, Band, Packet Loss %, Latency, and optional JPEG/PNG photo `<= 450 KB`).
  - Staff endpoints `GET /api/tickets`, `GET /api/tickets/:id/photo`, `PATCH /api/tickets/:id/status`, and 1-click token-deducting code generator `POST /api/tickets/:id/create-code`.
  - Web Panel **Requests (`N`)** modal (`#btnTickets`, `#ticketsModal`) and Android **Request Callback / Ticket** dialog (`showRequestCallbackDialog()`).
- **Router Brand Auto-Detection:**
  - Added `detectRouterVendor()` in [`server/src/proxyHandler.js`](./server/src/proxyHandler.js) identifying `GX / Realtek ONT`, `Syrotech ONT`, `Netlink ONT`, `TP-Link`, `Tenda`, `D-Link`, `Huawei ONT`, `Nokia ONT`, `ZTE ONT`, and `MikroTik`, rendered as a badge on active Web Panel session cards.
- **Session Extend (`+15m`) & Web Audio Connect Chime:**
  - Added `SessionStore.extendSession()` & `POST /api/sessions/:code/extend` (adds `+15` minutes, capped at max `2` extensions / `120` mins) + `session_extended` WebSocket message updating countdown timer live in [`TunnelService.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/TunnelService.kt).
  - Added Web Audio connect alert chime and `#btnSoundToggle` (`Sound: On / Muted`) in [`server/public/app.js`](./server/public/app.js).
- **Android Live Signal Meter, Pulsing Status Dot, Reseller Logo Cache & App Update Banner:**
  - Added `showLiveSignalMeterDialog()` polling Wi-Fi RSSI (`dBm`), band, and link speed every `1s` for room-by-room Wi-Fi checks.
  - Added pulsing alpha animation (`startDotPulse()` / `stopDotPulse()`) on the `ONLINE` server indicator dot.
  - Added local caching of custom reseller logos (`filesDir/last_brand_logo.png`) on the Home header (`#ivHomeLogo`).
  - Added `appUpdate` metadata in `/api/app-config` (`APP_LATEST_VERSION_CODE`, `APP_LATEST_VERSION_NAME`, `APP_UPDATE_URL`) and `#cardAppUpdateBanner` in Android Home UI.
- **Daily Non-Secret Auto-Backup (`server/src/backup.js`):**
  - Snapshots `users.json`, `credit_ledger.json`, `session_history.json`, and `tickets.json` once daily into `server/data/backups/YYYY-MM-DD/` (keeping latest `7` folders; explicitly excludes `.session_secret`).

### Changed
- **History Modal Search & Duration Calculation Fix:** Added live search query (`q`) and status filter (`status`) to `GET /api/sessions/history` and `#historyModal`, and fixed `data.history` field binding in [`server/public/app.js`](./server/public/app.js).
- **Strict Pure-JVM HTTPS URL Validator:** Centralized `NetworkUtils.isSafeHttpsUrl()` in [`NetworkUtils.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/NetworkUtils.kt) shared by [`WebPortalActivity.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/WebPortalActivity.kt) and unit tests.

### Upgraded
- **Android App Version:** Bumped `versionName` `"1.4.1"` → `"1.5.0"` and `versionCode` `9` → `10`.
- **Payload & Limit Enforcement:** Tightened JSON limit to `64 KB` (`smallJsonParser`) on auth, session creation, router-switch, and extend endpoints, and `512 KB` on branding/ticket routes.
- **CSV Injection Neutralization:** Upgraded CSV cell escaping in `/api/sessions/history.csv` from `/^[=+\-@]/` to `/^[=+\-@\t\r]/`.

### Removed
- **Express HTML Error Stack Leaks:** Replaced default Express error HTML/path trace responses with a hardened JSON error handler (`413 Payload too large`, `400 Malformed JSON body`, `500 Internal server error`) exposing zero local file paths.

### Security
- Added `sanitizeJsonBody` rejecting `__proto__`, `constructor`, `prototype` keys and payloads nested deeper than `8` levels (`400`).
- Enforced per-IP ticket submission flood guard (`5` requests per `15` minutes -> `429`), router-context/cross-origin ticket blocks (`403`), non-string JSON login type-confusion rejection (`401`), JPEG/PNG magic-byte checks (`400`), `Cache-Control: no-store`, and `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'` across `/panel` and `/api`.

### Verified
- `npm test` ([`server/test/server.test.js`](./server/test/server.test.js)): **13/13** integration & attack-simulation tests passed (`0` failed, `0` skipped).
- Android unit tests ([`SecurityAndNetworkTest.kt`](./android-app/app/src/test/java/com/sundarambroadband/remote/SecurityAndNetworkTest.kt)): **6/6** passed (`0` failed, `0` skipped).
- Release builds signed & verified: `app-release.apk` (`2,522,854` bytes, `apksigner` v2 valid, `CAMERA` absent, `RELEASE_APK_CONTAINS_DOMAIN_UTF8_OR_UTF16=False`) & `app-release.aab` (`3,389,427` bytes, `jarsigner` verified).

---

## [v1.4.1] — 2026-11-27

**Git Tag:** `v1.4.1` · **Commit:** `26b7c1e` · **Android:** `v1.4.1` (`versionCode 9`)

### Added
- **AnyDesk / UltraViewer Live Server Connection Bar (`#cardServerConnection`):** Prominent top banner in [`activity_main.xml`](./android-app/app/src/main/res/layout/activity_main.xml) showing live server connectivity (`ONLINE` green, `CHECKING` amber, `OFFLINE` red) with glowing dot drawables (`bg_dot_online`, `bg_dot_warn`, `bg_dot_offline`), live server ping latency (`ms`), active transport path (`Wi-Fi`, `Mobile Data`, `Wi-Fi + Mobile Data`), and one-tap manual recheck.
- **Automatic Foreground Server Heartbeat:** Added `NetworkUtils.measureLockedServerLatencyMs()` and `NetworkUtils.checkServerHeartbeat()` in [`NetworkUtils.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/NetworkUtils.kt) paired with a `14`-second heartbeat loop in [`MainActivity.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/MainActivity.kt).
- **Hero Readiness Chips & Diagnostics Server Row:** Added `#chipRouterReady`, `#chipCloudReady`, and a `Support Server` diagnostics row (`#tvServerRowStatus`), plus a live connected badge on `layoutActive`.
- **Modern Vector Icons & Dark-Slate Surfaces:** Added 21 XML drawables (`bg_hero_card`, `bg_tile`, `bg_tile_whatsapp`, `bg_status_*`, `bg_dot_*`, `bg_icon_badge_*`, `ic_speed`, `ic_wallet`, `ic_wrench`, `ic_grid`, `ic_chat`, `ic_phone`, `ic_camera`).

### Changed
- **Action Button Text & Overflow Fix:** Updated cramped `"Internet Settings"` / `"Reconnect Both"` buttons to non-wrapping `"Open Settings"` and `"Reconnect"` with `14dp` corner radius across main screen and bottom sheets ([`bottom_sheet_otp.xml`](./android-app/app/src/main/res/layout/bottom_sheet_otp.xml), [`dialog_consent.xml`](./android-app/app/src/main/res/layout/dialog_consent.xml)).
- **Localized Status Labels:** Updated [`AppStrings.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/AppStrings.kt) for `EN`, `বাংলা`, and `हिन्दी` server status strings.

### Upgraded
- **Android App Version:** Bumped `versionName` `"1.4.0"` → `"1.4.1"` and `versionCode` `8` → `9`.
- **Color Palette Contrast:** Deepened `bg_dark` to `#070D19` and refined card borders (`#223354`) in [`colors.xml`](./android-app/app/src/main/res/values/colors.xml).

### Removed
- **Cluttered 8-Button Outlined Home Grid:** Removed the 4 stacked rows of 8 outlined buttons (`btnToolPlans`, `btnToolTv`, `btnToolReferral` as separate home grid rows) and consolidated them cleanly under the **2x2 Vector-Icon Quick Action Tiles** (`Speed Test`, `Self-Care`, `Auto Fix Check`, `Plans & TV` sheet) + compact **WhatsApp Help / Call** support dock.

### Verified
- Android unit tests (`SecurityAndNetworkTest`): **4/4** passed (`0` failed, `0` skipped).
- Signed release APK (`2,517,302` bytes) & AAB (`3,377,702` bytes) verified, `RELEASE_APK_CONTAINS_DOMAIN_UTF8_OR_UTF16=False`.

---

## [v1.4.0] — 2026-11-27

**Git Tag:** `v1.4.0` · **Commit:** `5d799de` · **Android:** `v1.4.0` (`versionCode 8`) · **Server:** `v1.0.0`

### Added
- **Full-Stack Multi-Tenant Remote Support Platform:**
  - Node.js Express + WebSocket relay server ([`server/src/index.js`](./server/src/index.js)) with 3-tier RBAC (`super_admin` → `admin` → `staff`), 1-code = 1-token deduction, zero-sum token transfers, and token history ledger ([`server/src/auth.js`](./server/src/auth.js)).
  - Extended per-company White-Label Branding (`supportPhone`, `supportWhatsapp`, `speedtestUrl`, `selfcareUrl`, `plansUrl`, `tvOttUrl`, custom logo upload, and `PATCH /api/branding/notice` notice banner + public `GET /api/app-config`).
  - Dual-Mode lossless HTTP reverse proxy ([`server/src/proxyHandler.js`](./server/src/proxyHandler.js)) preserving GB2312/latin1 router bytes, supporting `/r/<code>/*` and wildcard subdomains, with built-in `/demo-router` ([`server/src/mockRouter.js`](./server/src/mockRouter.js)) and real-time customer activity detection ([`server/src/activityDetector.js`](./server/src/activityDetector.js)).
  - WhatsApp 1-tap deep-link landing `GET /open/:code` (`mysundaram://open?code=XXXXXX`) and Android `/.well-known/assetlinks.json`.
  - Temporary Router / ONU LED Photo upload (`router_photo` WS event -> `GET /api/sessions/:code/photo/:index`) and Web Panel gallery modal without requiring Android `CAMERA` manifest permission.
  - Persistent Session History (`server/data/session_history.json`) with Web Panel History modal & CSV export (`GET /api/sessions/history.csv`).
- **Native Android App (`android-app/`):**
  - Dual-network split transport ([`TunnelService.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/TunnelService.kt)) keeping Wi-Fi bound to local LAN gateway while using Cellular Mobile Data to reach the relay when WAN internet is down.
  - Built-in HTTPS-only [`WebPortalActivity.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/WebPortalActivity.kt) for Speed Test, Self-Care, Fiber Plans, and TV & OTT.
  - Wi-Fi Radio Signal (`dBm`), Band (`2.4 / 5 / 6 GHz`), Link Speed (`Mbps`), 4-probe Gateway Packet Loss `%`, `/24` Secondary LAN Router Auto-Discovery + Panel Router Switcher, and Auto Troubleshooter report.
  - 3-Language switcher (`EN` / `বাংলা` / `हिन्दी`) via [`AppStrings.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/AppStrings.kt).
- **Repository Hygiene & Guides:**
  - [`README.md`](./README.md), [`PLAY_STORE_CHECKLIST.md`](./PLAY_STORE_CHECKLIST.md), [`.gitignore`](./.gitignore), and [`.gitattributes`](./.gitattributes).

### Changed & Upgraded
- **Hardened Relay Transport & Privacy:** Replaced unencrypted/editable server configuration with XOR-obfuscated locked server host + DoH (`1.1.1.1` / `8.8.8.8`) DNS fallback in [`EndpointVault.kt`](./android-app/app/src/main/java/com/sundarambroadband/remote/EndpointVault.kt), and updated privacy disclosures ([`privacy.html`](./server/public/privacy.html)) for temporary ONU photo sharing.

### Removed
- **Removed Plaintext Server Domain & In-App URL Editor:** Excluded runtime secrets (`server/data/`, `.env`), signing keystores (`android-app/keystore/`, `keystore.properties`), `node_modules/`, build caches, and binary bundles (`.apk`, `.aab`, `.zip`) from Git tracking via [`.gitignore`](./.gitignore).

### Security
- Enforced `scrypt` password hashing, HMAC-SHA256 cookies with `pwVersion` invalidation, per-IP login/code rate limits, RFC1918 LAN target locking + traversal blocking, router-to-panel request blocking, Cloudflare/panel cookie stripping, XHR/AJAX shim guard, and Slowloris HTTP timeouts.

### Verified
- `npm test`: **11/11** server integration tests passed (`0` failed, `0` skipped).
- `SecurityAndNetworkTest`: **4/4** Android unit tests passed.
- Signed release APK (`2,502,081` bytes) & AAB (`3,363,850` bytes) verified, `RELEASE_APK_CONTAINS_DOMAIN=False`.
