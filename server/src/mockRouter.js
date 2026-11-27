const express = require('express');

/**
 * Creates a lightweight realistic simulated Wi-Fi router web UI mounted under `/demo-router`.
 * Useful for previewing and testing a router login -> cookie -> redirect -> Wi-Fi/PPPoE flow locally.
 */
function createMockRouterApp() {
  const router = express.Router();
  router.use(express.urlencoded({ extended: false }));

  const state = {
    ssid: 'GenByte 2G',
    wifiPassword: 'old-pass-123',
    channel: '6',
    pppoeUser: 'karim_pppoe@sundaram',
    pppoeConnected: true,
    authedTokens: new Set(),
  };

  function isAuthed(req) {
    const cookieHeader = req.headers.cookie || '';
    const match = cookieHeader.match(/mock_router_auth=([^;]+)/);
    return Boolean(match && state.authedTokens.has(match[1]));
  }

  router.get('/', (req, res) => {
    const base = req.baseUrl || '';
    if (!isAuthed(req)) {
      return res.redirect(`${base}/login.html`);
    }
    res.redirect(`${base}/wireless.html`);
  });

  router.get('/login.html', (req, res) => {
    const base = req.baseUrl || '';
    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Router Login — Demo Router</title>
  <link rel="stylesheet" href="${base}/router-style.css" />
</head>
<body>
  <div class="card">
    <div class="brand">TP-Demo AX1500 · Local Gateway</div>
    <h1>Router Login</h1>
    <p class="sub">Sign in to manage your router (demo user: <code>admin</code> / <code>admin</code>)</p>
    <form method="POST" action="${base}/dologin">
      <label>Username</label>
      <input name="username" value="admin" required />
      <label>Password</label>
      <input name="password" type="password" value="admin" required />
      <button type="submit">Login</button>
    </form>
  </div>
</body>
</html>`);
  });

  router.post('/dologin', (req, res) => {
    const base = req.baseUrl || '';
    const { username, password } = req.body || {};
    if (username === 'admin' && password === 'admin') {
      const token = Math.random().toString(36).slice(2);
      state.authedTokens.add(token);
      res.setHeader('Set-Cookie', `mock_router_auth=${token}; Path=${base || '/'}; HttpOnly`);
      return res.redirect(`${base}/wireless.html`);
    }
    return res
      .status(401)
      .type('html')
      .send(`<p>Invalid credentials. <a href="${base}/login.html">Back</a></p>`);
  });

  router.get('/wireless.html', (req, res) => {
    const base = req.baseUrl || '';
    if (!isAuthed(req)) return res.redirect(`${base}/login.html`);
    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Wireless Settings — Demo Router</title>
  <link rel="stylesheet" href="${base}/router-style.css" />
</head>
<body>
  <div class="card wide">
    <nav>
      <a class="active" href="${base}/wireless.html">Wireless Settings</a>
      <a href="${base}/wan.html">Internet (WAN / PPPoE)</a>
      <a href="${base}/status.html">Connected Devices</a>
    </nav>
    <h1>Wireless Settings</h1>
    <form method="POST" action="${base}/wifi/save">
      <label>Wi-Fi Name (SSID)</label>
      <input name="ssid" value="${escapeHtml(state.ssid)}" required />
      <label>Wi-Fi Password</label>
      <input name="wifiPassword" value="${escapeHtml(state.wifiPassword)}" required />
      <label>2.4 GHz Channel</label>
      <select name="channel">
        <option value="1" ${state.channel === '1' ? 'selected' : ''}>Channel 1</option>
        <option value="6" ${state.channel === '6' ? 'selected' : ''}>Channel 6</option>
        <option value="11" ${state.channel === '11' ? 'selected' : ''}>Channel 11</option>
      </select>
      <button type="submit">Save Wi-Fi Settings</button>
    </form>
  </div>
</body>
</html>`);
  });

  router.post('/wifi/save', (req, res) => {
    const base = req.baseUrl || '';
    if (!isAuthed(req)) return res.redirect(`${base}/login.html`);
    state.ssid = String(req.body.ssid || state.ssid);
    state.wifiPassword = String(req.body.wifiPassword || state.wifiPassword);
    state.channel = String(req.body.channel || state.channel);
    res.redirect(`${base}/wireless.html`);
  });

  router.get('/wan.html', (req, res) => {
    const base = req.baseUrl || '';
    if (!isAuthed(req)) return res.redirect(`${base}/login.html`);
    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>WAN / PPPoE — Demo Router</title>
  <link rel="stylesheet" href="${base}/router-style.css" />
</head>
<body>
  <div class="card wide">
    <nav>
      <a href="${base}/wireless.html">Wireless Settings</a>
      <a class="active" href="${base}/wan.html">Internet (WAN / PPPoE)</a>
      <a href="${base}/status.html">Connected Devices</a>
    </nav>
    <h1>Internet (WAN · PPPoE)</h1>
    <p class="badge ${state.pppoeConnected ? 'ok' : 'err'}">
      Status: ${state.pppoeConnected ? 'Connected' : 'Disconnected'}
    </p>
    <form method="POST" action="${base}/wan/save">
      <label>PPPoE Username</label>
      <input name="pppoeUser" value="${escapeHtml(state.pppoeUser)}" required />
      <label>PPPoE Password</label>
      <input name="pppoePass" type="password" value="••••••••" required />
      <button type="submit">Save &amp; Connect</button>
    </form>
  </div>
</body>
</html>`);
  });

  router.post('/wan/save', (req, res) => {
    const base = req.baseUrl || '';
    if (!isAuthed(req)) return res.redirect(`${base}/login.html`);
    state.pppoeUser = String(req.body.pppoeUser || state.pppoeUser);
    state.pppoeConnected = true;
    res.redirect(`${base}/wan.html`);
  });

  router.get('/status.html', (req, res) => {
    const base = req.baseUrl || '';
    if (!isAuthed(req)) return res.redirect(`${base}/login.html`);
    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Status — Demo Router</title>
  <link rel="stylesheet" href="${base}/router-style.css" />
</head>
<body>
  <div class="card wide">
    <nav>
      <a href="${base}/wireless.html">Wireless Settings</a>
      <a href="${base}/wan.html">Internet (WAN / PPPoE)</a>
      <a class="active" href="${base}/status.html">Connected Devices</a>
    </nav>
    <h1>Live Overview</h1>
    <p>SSID: <strong>${escapeHtml(state.ssid)}</strong> · Channel: <strong>${escapeHtml(state.channel)}</strong></p>
    <table>
      <tr><th>Device</th><th>IP</th><th>Signal</th></tr>
      <tr><td>Karim-Phone</td><td>192.168.0.101</td><td>-48 dBm</td></tr>
      <tr><td>Living-TV</td><td>192.168.0.104</td><td>-63 dBm</td></tr>
      <tr><td>CCTV-DVR</td><td>192.168.0.120</td><td>LAN</td></tr>
    </table>
  </div>
</body>
</html>`);
  });

  router.get('/router-style.css', (_req, res) => {
    res.type('css').send(`
      body { font-family: system-ui, sans-serif; background: #f1f5f9; margin: 0; padding: 40px 16px; color: #0f172a; }
      .card { max-width: 420px; margin: 0 auto; background: #fff; padding: 28px; border-radius: 14px; box-shadow: 0 10px 30px rgba(15,23,42,.08); }
      .card.wide { max-width: 640px; }
      .brand { font-size: 12px; font-weight: 700; color: #0284c7; text-transform: uppercase; letter-spacing: .05em; }
      h1 { margin: 8px 0 6px; font-size: 22px; }
      .sub { color: #64748b; font-size: 13px; margin-bottom: 18px; }
      label { display: block; font-size: 13px; font-weight: 600; margin: 12px 0 6px; }
      input, select { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; }
      button { margin-top: 18px; width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #0284c7; color: #fff; font-weight: 600; cursor: pointer; }
      nav { display: flex; gap: 10px; border-bottom: 1px solid #e2e8f0; padding-bottom: 12px; margin-bottom: 18px; }
      nav a { text-decoration: none; color: #475569; font-size: 13px; font-weight: 600; padding: 6px 10px; border-radius: 6px; }
      nav a.active { background: #e0f2fe; color: #0369a1; }
      table { width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 14px; }
      th, td { text-align: left; padding: 8px; border-bottom: 1px solid #e2e8f0; }
      .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 13px; font-weight: 600; }
      .badge.ok { background: #dcfce7; color: #166534; }
      .badge.err { background: #fee2e2; color: #991b1b; }
    `);
  });

  return router;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = { createMockRouterApp };
