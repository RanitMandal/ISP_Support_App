# Server Security & DDoS Hardening Guide (Layer 3 / 4 / 7)

The Node.js relay (`server/src/index.js`) enforces **Layer-7 (HTTP / WebSocket)** rate limits, payload caps, input validation, and RBAC isolation. Network-layer **ICMP, UDP, and TCP SYN floods** occur before packets reach Node.js and must be defended at the VPS firewall, Linux kernel, and edge CDN layer.

## 1. Defense Matrix by Attack Layer

| Layer / Vector | Where Mitigated | Built-In Defense |
| :--- | :--- | :--- |
| **ICMP Flood (Ping Flood)** | Linux `sysctl` + `ufw` + Cloud Firewall | Rate-limit or drop public ICMP echo requests at VPS cloud firewall & kernel (`icmp_echo_ignore_broadcasts=1`) |
| **UDP Flood (QUIC / DNS / CharGen)** | Cloud Firewall + `ufw` + Cloudflare | **Drop ALL inbound UDP** to the origin VPS (Node relay only uses TCP 80/443 or Cloudflare Tunnel outbound TCP/QUIC) |
| **TCP SYN Flood / Half-Open** | Cloudflare Proxy + Linux `sysctl` | Enable `net.ipv4.tcp_syncookies = 1` + place origin behind Cloudflare Named Tunnel (`cloudflared`) so origin IP is never exposed |
| **Slowloris / Slow Headers** | `server/src/index.js` (`http.createServer`) | `headersTimeout = 15s`, `requestTimeout = 30s`, `keepAliveTimeout = 10s`, `maxHeadersCount = 64` |
| **HTTP L7 Flood & Brute Force** | `server/src/index.js` + `auth.js` | Per-IP rate limits: `240/min` API/panel, `600/min` router proxy, `5/15min` tickets, `15/10min` 6-digit OTP attempts, `10/10min` login attempts (`429`) |
| **SQL / NoSQL / Command Injection** | App Architecture + `ticketStore.js` + `auth.js` | Zero SQL database or shell invocation (`child_process`); strict primitive type checks, safe JSON stores, CSV formula neutralization (`/^[=+\-@\t\r]/`) |
| **XSS / CSRF / CRLF / SSRF / IDOR** | `proxyHandler.js` + `index.js` + Android `TunnelService.kt` | Strict RFC1918 LAN target locking, encoded path-traversal blocking, CRLF stripping on `Location`/`Set-Cookie`, origin & router-context `403`, cross-tenant RBAC checks |

## 2. Recommended Linux VPS Defensive Hardening

1. **Hide Origin Server IP Behind Cloudflare Tunnel:**
   - Do **not** open port `3000` publicly on `0.0.0.0` in VPS firewall when running `cloudflared` tunnel (`localhost:3000` only). Attackers scanning your VPS IPv4 then cannot reach Node.js directly.
2. **Firewall (`ufw`):** Block all unsolicited UDP and non-essential TCP ports at host firewall (allow SSH on your admin port + HTTP/HTTPS only if using direct reverse proxy).
3. **Kernel `sysctl` TCP SYN Flood Protection (`/etc/sysctl.d/99-hardening.conf`):**
   ```ini
   net.ipv4.tcp_syncookies = 1
   net.ipv4.tcp_max_syn_backlog = 4096
   net.ipv4.tcp_synack_retries = 2
   net.ipv4.icmp_echo_ignore_broadcasts = 1
   net.ipv4.icmp_ignore_bogus_error_responses = 1
   ```

## 3. Running Automated Security Checks

```powershell
cd server
npm test             # Runs integration + defensive security regression tests
npm run security-check
```
