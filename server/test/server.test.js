const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const { createAppServer } = require('../src/index');
const { AuthManager } = require('../src/auth');
const { SessionStore } = require('../src/sessionStore');

async function startTestServer(options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-auth-test-'));
  const auth = new AuthManager({
    dataDir: tmpDir,
    defaultAdminUser: 'admin',
    defaultAdminPass: 'sundaram@2026',
  });
  const store = new SessionStore({ durationMinutes: options.durationMinutes || 30, dataDir: tmpDir });
  const { server, store: activeStore, tickets } = createAppServer({
    store,
    auth,
    dataDir: tmpDir,
    wildcardDomain: options.wildcardDomain || '',
    publicProtocol: options.publicProtocol || 'http',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    server,
    store: activeStore,
    auth,
    tickets,
    tmpDir,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    wsBaseUrl: `ws://127.0.0.1:${addr.port}`,
    port: addr.port,
  };
}

async function loginAsStaff(baseUrl, username = 'admin', password = 'sundaram@2026') {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  const cookies = res.headers.getSetCookie
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie')];
  const sessionCookie = cookies.find((c) => c && c.startsWith('sb_staff_session='));
  assert.ok(sessionCookie);
  return sessionCookie.split(';')[0];
}

describe('Sundaram Broadband Remote Router Server (with Auth)', () => {
  const cleanups = [];

  after(async () => {
    for (const fn of cleanups) {
      await fn();
    }
  });

  function registerCleanup(ctx, extraClose) {
    cleanups.push(async () => {
      ctx.store.stop();
      await new Promise((r) => ctx.server.close(r));
      if (extraClose) await extraClose();
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
    });
  }

  it('blocks unauthenticated access to panel, API, WS, and router links while serving login page and health', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const healthRes = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.ispName, 'Sundaram Broadband');
    assert.equal(health.lanIps, undefined);

    const panelRedirect = await fetch(`${ctx.baseUrl}/panel/remote`, { redirect: 'manual' });
    assert.equal(panelRedirect.status, 302);
    assert.match(panelRedirect.headers.get('location'), /^\/panel\/login\.html/);

    const loginPageRes = await fetch(`${ctx.baseUrl}/panel/login.html`);
    assert.equal(loginPageRes.status, 200);
    assert.match(await loginPageRes.text(), /Staff Support Login/);

    const privacyRes = await fetch(`${ctx.baseUrl}/privacy`);
    assert.equal(privacyRes.status, 200);
    assert.match(await privacyRes.text(), /Privacy Policy — My Sundaram/);

    const unauthSessions = await fetch(`${ctx.baseUrl}/api/sessions`);
    assert.equal(unauthSessions.status, 401);

    const unauthWs = new WebSocket(`${ctx.wsBaseUrl}/ws/panel`);
    await new Promise((resolve) => {
      unauthWs.on('unexpected-response', (_req, res) => {
        assert.equal(res.statusCode, 401);
        resolve();
      });
      unauthWs.on('error', () => resolve());
    });
  });

  it('supports login, technician user creation, and password change', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const adminCookie = await loginAsStaff(ctx.baseUrl);

    const panelRes = await fetch(`${ctx.baseUrl}/panel/remote`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(panelRes.status, 200);
    assert.match(await panelRes.text(), /Sundaram Broadband/);

    // Admin creates technician account
    const createTechRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ username: 'tech1', password: 'techpass123', role: 'tech' }),
    });
    assert.equal(createTechRes.status, 201);

    // Technician logs in and cannot access /api/users (403)
    const techCookie = await loginAsStaff(ctx.baseUrl, 'tech1', 'techpass123');
    const techUsersRes = await fetch(`${ctx.baseUrl}/api/users`, {
      headers: { Cookie: techCookie },
    });
    assert.equal(techUsersRes.status, 403);

    // Technician changes own password
    const pwRes = await fetch(`${ctx.baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: techCookie },
      body: JSON.stringify({ currentPassword: 'techpass123', newPassword: 'newpass456' }),
    });
    assert.equal(pwRes.status, 200);
    await loginAsStaff(ctx.baseUrl, 'tech1', 'newpass456');
  });

  it('creates 6-digit code, connects phone tunnel, proxies router HTTP with cookie/redirect rewriting and logs activity', async () => {
    const fakeRouter = http.createServer((req, res) => {
      if (req.url === '/') {
        res.statusCode = 302;
        res.setHeader('Location', '/login.html');
        return res.end();
      }
      if (req.url === '/login.html') {
        res.setHeader('Content-Type', 'text/html');
        return res.end('<html><head><link rel="stylesheet" href="/style.css"></head><body><h1>Mock Router</h1><form action="/dologin" method="POST"></form></body></html>');
      }
      if (req.url === '/dologin' && req.method === 'POST') {
        res.setHeader('Set-Cookie', 'router_sid=abc123; Path=/; HttpOnly');
        res.statusCode = 302;
        res.setHeader('Location', '/wireless.html');
        return res.end();
      }
      if (req.url === '/wireless.html') {
        assert.match(req.headers.cookie || '', /router_sid=abc123/);
        res.setHeader('Content-Type', 'text/html');
        return res.end('<html><body>SSID: GenByte 2G</body></html>');
      }
      res.statusCode = 404;
      res.end('Not found');
    });
    await new Promise((resolve) => fakeRouter.listen(0, '127.0.0.1', resolve));
    const routerPort = fakeRouter.address().port;

    const ctx = await startTestServer();
    registerCleanup(ctx, () => new Promise((r) => fakeRouter.close(r)));

    const staffCookie = await loginAsStaff(ctx.baseUrl);

    const createRes = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
      body: JSON.stringify({ customerName: 'Karim Mia', customerId: 'ID 2041' }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.match(created.code, /^\d{6}$/);
    assert.equal(created.createdBy, 'admin');

    // Public customer app validates code without staff login and receives minimal payload (no URL/customer leak)
    const valRes = await fetch(`${ctx.baseUrl}/api/tunnel/validate/${created.code}`);
    assert.equal(valRes.status, 200);
    const valJson = await valRes.json();
    assert.equal(valJson.valid, true);
    assert.equal(valJson.shareUrl, undefined);
    assert.equal(valJson.customerName, undefined);

    const phoneWs = new WebSocket(
      `${ctx.wsBaseUrl}/ws/phone?code=${created.code}&device=Samsung%20A34&wifi=GenByte%202G&routerIp=127.0.0.1&path=Mobile%20data`
    );

    const receivedLogs = [];
    await new Promise((resolve, reject) => {
      phoneWs.on('error', reject);
      phoneWs.on('message', async (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') {
          resolve();
        } else if (msg.type === 'activity_log') {
          receivedLogs.push(msg.entry.message);
        } else if (msg.type === 'http_request') {
          const reqHeaders = { ...(msg.headers || {}) };
          delete reqHeaders.host;
          delete reqHeaders['content-length'];
          const upstream = await fetch(`http://127.0.0.1:${routerPort}${msg.path}`, {
            method: msg.method,
            headers: reqHeaders,
            body:
              msg.method !== 'GET' && msg.method !== 'HEAD' && msg.bodyBase64
                ? Buffer.from(msg.bodyBase64, 'base64')
                : undefined,
            redirect: 'manual',
          });
          const bodyBuf = Buffer.from(await upstream.arrayBuffer());
          const outHeaders = {};
          upstream.headers.forEach((v, k) => {
            if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(k)) {
              outHeaders[k] = v;
            }
          });
          phoneWs.send(
            JSON.stringify({
              type: 'http_response',
              reqId: msg.reqId,
              status: upstream.status,
              headers: outHeaders,
              bodyBase64: bodyBuf.toString('base64'),
            })
          );
        }
      });
    });

    // Unauthenticated visitor cannot open router tunnel link
    const blockedRouter = await fetch(`${ctx.baseUrl}/r/${created.code}/`, { redirect: 'manual' });
    assert.equal(blockedRouter.status, 302);
    assert.match(blockedRouter.headers.get('location'), /^\/panel\/login\.html/);

    // Authenticated technician opens router
    const rootRes = await fetch(`${ctx.baseUrl}/r/${created.code}/`, {
      headers: { Cookie: staffCookie },
      redirect: 'manual',
    });
    assert.equal(rootRes.status, 302);
    assert.equal(rootRes.headers.get('location'), `/r/${created.code}/login.html`);

    const loginPageRes = await fetch(`${ctx.baseUrl}/r/${created.code}/login.html`, {
      headers: { Cookie: staffCookie },
    });
    assert.equal(loginPageRes.status, 200);
    const loginHtml = await loginPageRes.text();
    assert.match(loginHtml, new RegExp(`href="/r/${created.code}/style\\.css"`));

    const loginPostRes = await fetch(`${ctx.baseUrl}/r/${created.code}/dologin`, {
      method: 'POST',
      headers: { Cookie: staffCookie },
      redirect: 'manual',
    });
    assert.equal(loginPostRes.status, 302);
    const setCookies = loginPostRes.headers.getSetCookie
      ? loginPostRes.headers.getSetCookie()
      : [loginPostRes.headers.get('set-cookie')];
    const routerCookie = setCookies.find((c) => c.includes('router_sid=abc123'));
    assert.ok(routerCookie);
    assert.match(routerCookie, /Path=\//);

    const wifiRes = await fetch(`${ctx.baseUrl}/r/${created.code}/wireless.html`, {
      headers: { Cookie: `${staffCookie}; router_sid=abc123` },
    });
    assert.equal(wifiRes.status, 200);
    assert.match(await wifiRes.text(), /SSID: GenByte 2G/);

    await new Promise((r) => setTimeout(r, 50));
    assert.ok(receivedLogs.includes("Opened your router's login page"));
    assert.ok(receivedLogs.includes('Logged in to the router'));
    assert.ok(receivedLogs.includes('Looked at Wi-Fi settings'));

    const endRes = await fetch(`${ctx.baseUrl}/api/sessions/${created.code}/end`, {
      method: 'POST',
      headers: { Cookie: staffCookie },
    });
    assert.equal(endRes.status, 200);
    phoneWs.close();
  });

  it('forwards router /api/* fallback POST bodies, strips CSP, and rewrites unquoted HTML attributes', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const staffCookie = await loginAsStaff(ctx.baseUrl);

    const createRes = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
      body: JSON.stringify({ customerName: 'Router API Test' }),
    });
    const created = await createRes.json();

    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'http_request') {
          if (msg.path === '/tabs.html') {
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: {
                  'content-type': 'text/html',
                  'content-security-policy': "script-src 'self'",
                  'x-frame-options': 'DENY',
                },
                bodyBase64: Buffer.from(
                  '<html><head><style>.tab{background:url(/img/t.png)}</style></head><body><script src=/js/tabs.js></script></body></html>'
                ).toString('base64'),
              })
            );
          } else {
            const reqBody = Buffer.from(msg.bodyBase64 || '', 'base64').toString('utf8');
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'application/json' },
                bodyBase64: Buffer.from(JSON.stringify({ path: msg.path, body: reqBody })).toString('base64'),
              })
            );
          }
        }
      });
    });

    const tabsRes = await fetch(`${ctx.baseUrl}/r/${created.code}/tabs.html`, {
      headers: { Cookie: staffCookie },
    });
    assert.equal(tabsRes.status, 200);
    assert.equal(tabsRes.headers.get('content-security-policy'), null);
    assert.equal(tabsRes.headers.get('x-frame-options'), null);
    const tabsHtml = await tabsRes.text();
    assert.match(tabsHtml, new RegExp(`src=/r/${created.code}/js/tabs\\.js`));
    assert.match(tabsHtml, new RegExp(`url\\(/r/${created.code}/img/t\\.png\\)`));

    const apiFallbackRes = await fetch(`${ctx.baseUrl}/api/wlan/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: staffCookie,
        Referer: `${ctx.baseUrl}/r/${created.code}/tabs.html`,
      },
      body: '{"ssid":"Sundaram5G"}',
    });
    assert.equal(apiFallbackRes.status, 200);
    const echo = await apiFallbackRes.json();
    assert.equal(echo.path, '/api/wlan/save');
    assert.equal(echo.body, '{"ssid":"Sundaram5G"}');

    phoneWs.close();
  });

  it('supports wildcard subdomain routing without path prefix when authenticated', async () => {
    const ctx = await startTestServer({ wildcardDomain: 'sundaram.test' });
    registerCleanup(ctx);

    const staffCookie = await loginAsStaff(ctx.baseUrl);

    const createRes = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
      body: JSON.stringify({ customerName: 'Rohan' }),
    });
    const created = await createRes.json();

    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'http_request') {
          phoneWs.send(
            JSON.stringify({
              type: 'http_response',
              reqId: msg.reqId,
              status: 200,
              headers: { 'content-type': 'text/plain' },
              bodyBase64: Buffer.from(`proxied:${msg.path}`).toString('base64'),
            })
          );
        }
      });
    });

    const subRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: ctx.port,
          path: '/status.json',
          method: 'GET',
          headers: {
            Host: `${created.slug}.sundaram.test`,
            Cookie: staffCookie,
          },
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode, body }));
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(subRes.status, 200);
    assert.equal(subRes.body, 'proxied:/status.json');
    phoneWs.close();
  });

  it('enforces partner/technician credit balance (1 credit = 1 code), ledger history, suspension, and tenant isolation', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const adminCookie = await loginAsStaff(ctx.baseUrl);

    // 1. Admin creates partner1 (2 credits) and partner2 (1 credit)
    const p1Create = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'partner1',
        displayName: 'Exord Online',
        password: 'p1pass123',
        role: 'partner',
        credits: 2,
      }),
    });
    assert.equal(p1Create.status, 201);
    assert.equal((await p1Create.json()).user.credits, 2);

    const p2Create = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'partner2',
        displayName: 'Sky Net',
        password: 'p2pass123',
        role: 'partner',
        credits: 1,
      }),
    });
    assert.equal(p2Create.status, 201);

    const p1Cookie = await loginAsStaff(ctx.baseUrl, 'partner1', 'p1pass123');
    const p2Cookie = await loginAsStaff(ctx.baseUrl, 'partner2', 'p2pass123');

    // 2. partner1 generates 2 codes (2 -> 1 -> 0 credits), 3rd fails with 402
    const c1Res = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1Cookie },
      body: JSON.stringify({ customerName: 'Customer A' }),
    });
    assert.equal(c1Res.status, 201);
    const c1 = await c1Res.json();
    assert.equal(c1.remainingCredits, 1);

    const c2Res = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1Cookie },
      body: JSON.stringify({ customerName: 'Customer B' }),
    });
    assert.equal(c2Res.status, 201);
    assert.equal((await c2Res.json()).remainingCredits, 0);

    const c3Fail = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1Cookie },
      body: JSON.stringify({ customerName: 'Customer C' }),
    });
    assert.equal(c3Fail.status, 402);
    assert.equal((await c3Fail.json()).code, 'INSUFFICIENT_CREDITS');

    // 3. Admin recharges partner1 with +5 credits
    const rechargeRes = await fetch(`${ctx.baseUrl}/api/users/partner1/credits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ amount: 5, reason: 'Cash recharge' }),
    });
    assert.equal(rechargeRes.status, 200);
    assert.equal((await rechargeRes.json()).user.credits, 5);

    const c4Res = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p1Cookie },
      body: JSON.stringify({ customerName: 'Customer D' }),
    });
    assert.equal(c4Res.status, 201);
    assert.equal((await c4Res.json()).remainingCredits, 4);

    // 4. partner2 creates 1 code and must NOT see or control partner1's sessions
    const p2SessRes = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: p2Cookie },
      body: JSON.stringify({ customerName: 'Sky Customer' }),
    });
    assert.equal(p2SessRes.status, 201);

    const p2List = await (await fetch(`${ctx.baseUrl}/api/sessions`, { headers: { Cookie: p2Cookie } })).json();
    assert.equal(p2List.sessions.length, 1);
    assert.equal(p2List.sessions[0].customerName, 'Sky Customer');

    const crossRouter = await fetch(`${ctx.baseUrl}/r/${c1.code}/`, { headers: { Cookie: p2Cookie } });
    assert.equal(crossRouter.status, 403);

    const crossEnd = await fetch(`${ctx.baseUrl}/api/sessions/${c1.code}/end`, {
      method: 'POST',
      headers: { Cookie: p2Cookie },
    });
    assert.equal(crossEnd.status, 403);

    // Admin sees all sessions across partners
    const adminList = await (await fetch(`${ctx.baseUrl}/api/sessions`, { headers: { Cookie: adminCookie } })).json();
    assert.equal(adminList.sessions.length, 4);

    // 5. partner1 ledger contains only partner1 transactions
    const p1Ledger = await (await fetch(`${ctx.baseUrl}/api/credits/ledger`, { headers: { Cookie: p1Cookie } })).json();
    assert.equal(p1Ledger.entries.length, 5);
    assert.ok(p1Ledger.entries.every((e) => e.username === 'partner1'));

    // 6. Admin suspends partner2 -> login rejected
    const suspendRes = await fetch(`${ctx.baseUrl}/api/users/partner2`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ active: false }),
    });
    assert.equal(suspendRes.status, 200);

    const p2SuspendedLogin = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'partner2', password: 'p2pass123' }),
    });
    assert.equal(p2SuspendedLogin.status, 401);
  });

  it('supports 3-tier super_admin -> admin -> staff hierarchy, zero-sum token transfers, staff refund on delete, and white-label branding', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const superCookie = await loginAsStaff(ctx.baseUrl);
    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    // 1. Super Admin creates two reseller Admin ISP companies with custom company names & logos
    const exordRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({
        username: 'exord_admin',
        displayName: 'Exord Boss',
        companyName: 'Exord Online',
        logoDataUrl: png1x1,
        password: 'exordpass123',
        role: 'admin',
        credits: 5,
      }),
    });
    assert.equal(exordRes.status, 201);
    const exordBody = await exordRes.json();
    assert.equal(exordBody.user.role, 'admin');
    assert.equal(exordBody.user.companyName, 'Exord Online');
    assert.equal(exordBody.user.credits, 5);

    const skyRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({
        username: 'sky_admin',
        companyName: 'SkyNet Fiber',
        password: 'skypass123',
        role: 'admin',
        credits: 2,
      }),
    });
    assert.equal(skyRes.status, 201);

    const exordCookie = await loginAsStaff(ctx.baseUrl, 'exord_admin', 'exordpass123');
    const skyCookie = await loginAsStaff(ctx.baseUrl, 'sky_admin', 'skypass123');

    // Verify /api/auth/me exposes effective white-label branding
    const exordMe = await (await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: exordCookie } })).json();
    assert.equal(exordMe.user.effectiveCompanyName, 'Exord Online');
    assert.equal(exordMe.user.effectiveLogoDataUrl, png1x1);

    // 2. Reseller Admin creates own staff with 2 tokens -> deducted from exord_admin (5 -> 3)
    const staffRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: exordCookie },
      body: JSON.stringify({
        username: 'exord_tech1',
        displayName: 'Rohan Tech',
        password: 'techpass123',
        role: 'admin', // Admin creating accounts must stay restricted to staff under self
        credits: 2,
      }),
    });
    assert.equal(staffRes.status, 201);
    const staffCreated = await staffRes.json();
    assert.equal(staffCreated.user.role, 'staff');
    assert.equal(staffCreated.user.parentAdmin, 'exord_admin');
    assert.equal(staffCreated.user.effectiveCompanyName, 'Exord Online');

    const exordAfterCreate = await (await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: exordCookie } })).json();
    assert.equal(exordAfterCreate.user.credits, 3);

    // Exceeding Admin's remaining 3 tokens fails with 402
    const tooManyRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: exordCookie },
      body: JSON.stringify({
        username: 'exord_tech2',
        password: 'techpass123',
        credits: 10,
      }),
    });
    assert.equal(tooManyRes.status, 402);

    // 3. Zero-sum token give (+1) and take (-1) between exord_admin and exord_tech1
    const giveRes = await fetch(`${ctx.baseUrl}/api/users/exord_tech1/credits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: exordCookie },
      body: JSON.stringify({ amount: 1, reason: 'Daily quota' }),
    });
    assert.equal(giveRes.status, 200);
    const giveJson = await giveRes.json();
    assert.equal(giveJson.user.credits, 3);
    assert.equal(giveJson.adminBalance, 2);

    const takeRes = await fetch(`${ctx.baseUrl}/api/users/exord_tech1/credits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: exordCookie },
      body: JSON.stringify({ amount: -1, reason: 'Recall unused token' }),
    });
    assert.equal(takeRes.status, 200);
    const takeJson = await takeRes.json();
    assert.equal(takeJson.user.credits, 2);
    assert.equal(takeJson.adminBalance, 3);

    // Cross-tenant admin cannot modify exord_tech1's tokens or view exord_admin users
    const crossGive = await fetch(`${ctx.baseUrl}/api/users/exord_tech1/credits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: skyCookie },
      body: JSON.stringify({ amount: 1 }),
    });
    assert.equal(crossGive.status, 400);

    // 4. Staff creates session -> inherits Exord branding, visible to exord_admin, hidden from sky_admin
    const staffCookie = await loginAsStaff(ctx.baseUrl, 'exord_tech1', 'techpass123');
    const sessRes = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
      body: JSON.stringify({ customerName: 'Exord Client' }),
    });
    assert.equal(sessRes.status, 201);
    const sess = await sessRes.json();
    assert.equal(sess.remainingCredits, 1);

    // Validate & custom logo endpoints for customer mobile app
    const valRes = await fetch(`${ctx.baseUrl}/api/tunnel/validate/${sess.code}`);
    assert.equal(valRes.status, 200);
    const valJson = await valRes.json();
    assert.equal(valJson.valid, true);
    assert.equal(valJson.companyName, 'Exord Online');
    assert.equal(valJson.ispName, 'Exord Online');
    assert.equal(valJson.hasCustomLogo, true);

    const logoRes = await fetch(`${ctx.baseUrl}/api/branding/logo/${sess.code}`);
    assert.equal(logoRes.status, 200);
    assert.equal(logoRes.headers.get('content-type'), 'image/png');
    const logoBytes = Buffer.from(await logoRes.arrayBuffer());
    assert.ok(logoBytes.length > 20);

    // Default session (super_admin without custom logo) returns hasCustomLogo: false & 404 on logo endpoint
    const superSess = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: superCookie },
        body: JSON.stringify({ customerName: 'Sundaram Direct' }),
      })
    ).json();
    const superVal = await (await fetch(`${ctx.baseUrl}/api/tunnel/validate/${superSess.code}`)).json();
    assert.equal(superVal.hasCustomLogo, false);
    const superLogoRes = await fetch(`${ctx.baseUrl}/api/branding/logo/${superSess.code}`);
    assert.equal(superLogoRes.status, 404);

    // Company isolation on sessions: exord_admin sees exord_tech1's session; sky_admin gets empty list & 403
    const exordSessions = await (await fetch(`${ctx.baseUrl}/api/sessions`, { headers: { Cookie: exordCookie } })).json();
    assert.equal(exordSessions.sessions.length, 1);
    assert.equal(exordSessions.sessions[0].code, sess.code);

    const skySessions = await (await fetch(`${ctx.baseUrl}/api/sessions`, { headers: { Cookie: skyCookie } })).json();
    assert.equal(skySessions.sessions.length, 0);

    const skyRouterTry = await fetch(`${ctx.baseUrl}/r/${sess.code}/`, { headers: { Cookie: skyCookie } });
    assert.equal(skyRouterTry.status, 403);

    // 5. Super Admin takes -1 token from exord_admin (3 -> 2), and deleting exord_tech1 refunds remaining 1 token (2 -> 3)
    const superTakeRes = await fetch(`${ctx.baseUrl}/api/users/exord_admin/credits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ amount: -1, reason: 'Super Admin adjustment' }),
    });
    assert.equal(superTakeRes.status, 200);
    assert.equal((await superTakeRes.json()).user.credits, 2);

    const delStaffRes = await fetch(`${ctx.baseUrl}/api/users/exord_tech1`, {
      method: 'DELETE',
      headers: { Cookie: exordCookie },
    });
    assert.equal(delStaffRes.status, 200);

    const exordFinal = await (await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: exordCookie } })).json();
    assert.equal(exordFinal.user.credits, 3);
  });

  it('prevents second device from hijacking an active 6-digit code, protects /demo-router, and rate-limits code brute-forcing', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const demoBlocked = await fetch(`${ctx.baseUrl}/demo-router`, { redirect: 'manual' });
    assert.equal(demoBlocked.status, 302);
    assert.match(demoBlocked.headers.get('location'), /^\/panel\/login\.html/);

    const adminCookie = await loginAsStaff(ctx.baseUrl);
    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ customerName: 'Lock Test' }),
      })
    ).json();

    const phone1 = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}`);
    await new Promise((resolve) => {
      phone1.on('message', (raw) => {
        if (JSON.parse(raw.toString()).type === 'welcome') resolve();
      });
    });

    // Second phone attempting to claim the same code must be rejected with 1008
    const phone2 = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}`);
    const closeCode = await new Promise((resolve) => {
      phone2.on('close', (code) => resolve(code));
    });
    assert.equal(closeCode, 1008);
    phone1.close();

    // Brute-forcing 15+ invalid codes triggers HTTP 429 rate limit
    let got429 = false;
    for (let i = 0; i < 18; i++) {
      const r = await fetch(`${ctx.baseUrl}/api/tunnel/validate/000000`);
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
  });

  it('preserves non-UTF8 (GB2312/latin1) router bytes, skips shim on AJAX text/html fragments, and strips panel/Cloudflare headers & cookies', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const adminCookie = await loginAsStaff(ctx.baseUrl);
    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ customerName: 'GX ONT Test' }),
      })
    ).json();

    let capturedForward = null;
    const gb2312Space = Buffer.from([0xa1, 0xa1]);
    const gbHtmlBuf = Buffer.concat([
      Buffer.from('<html><head><meta charset="gb2312"></head><body>Username:'),
      gb2312Space,
      Buffer.from('<form action="/boaform/admin/formLogin" method="POST"></form></body></html>'),
    ]);

    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'http_request') {
          if (msg.path === '/cgi-bin/login.asp') {
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'text/html; charset=gb2312' },
                bodyBase64: gbHtmlBuf.toString('base64'),
              })
            );
          } else {
            capturedForward = msg;
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'text/html' },
                bodyBase64: Buffer.from('ok').toString('base64'),
              })
            );
          }
        }
      });
    });

    // 1. Non-UTF8 HTML retains exact GB2312 bytes (0xA1 0xA1) instead of UTF-8 U+FFFD mojibake
    const loginPageRes = await fetch(`${ctx.baseUrl}/r/${created.code}/cgi-bin/login.asp`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(loginPageRes.status, 200);
    const returnedBuf = Buffer.from(await loginPageRes.arrayBuffer());
    assert.ok(returnedBuf.includes(gb2312Space), 'Expected raw GB2312 bytes to remain intact');
    assert.ok(!returnedBuf.includes(Buffer.from([0xef, 0xbf, 0xbd])), 'Must not corrupt bytes to U+FFFD');
    assert.match(returnedBuf.toString('latin1'), new RegExp(`action="/r/${created.code}/boaform/admin/formLogin"`));

    // 2. XHR/AJAX text/html response without document wrapper must NOT receive <script data-sb-shim>, and CF/panel cookies & headers are stripped
    const ajaxRes = await fetch(`${ctx.baseUrl}/r/${created.code}/boaform/admin/formLogin`, {
      method: 'POST',
      headers: {
        Cookie: `${adminCookie}; sb_active_code=${created.code}; cf_clearance=cfval; SESSIONID=router99`,
        'CF-Connecting-IP': '1.2.3.4',
        'CF-Ray': 'abc-DEL',
        'X-Forwarded-For': '1.2.3.4',
        'Sec-Fetch-Dest': 'empty',
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'username=admin&psd=pass123',
    });
    assert.equal(ajaxRes.status, 200);
    assert.equal(await ajaxRes.text(), 'ok');

    assert.ok(capturedForward);
    assert.equal(capturedForward.headers.Cookie, 'SESSIONID=router99');
    assert.equal(capturedForward.headers.cookie, undefined);
    assert.equal(
      Object.keys(capturedForward.headers).some((k) => /^(cf-|x-forwarded)/i.test(k)),
      false
    );
    assert.equal(capturedForward.headers['CF-Connecting-IP'], undefined);
    assert.equal(capturedForward.headers['CF-Ray'], undefined);
    assert.equal(capturedForward.headers['X-Forwarded-For'], undefined);

    phoneWs.close();
  });

  it('hardens against routerIp ReDoS/XSS, router-to-panel API abuse, cross-origin mutations, oversized passwords, and revokes tokens on password reset', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const adminCookie = await loginAsStaff(ctx.baseUrl);

    // 1. Oversized password > 128 chars rejected cleanly
    const longPwRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'sec_staff',
        password: 'A'.repeat(200),
        role: 'staff',
      }),
    });
    assert.equal(longPwRes.status, 400);

    // 2. Create staff and confirm password change immediately invalidates previous session cookie
    const createRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'sec_staff',
        displayName: "O'Connor <img onerror=x>",
        password: 'initialPass1',
        role: 'staff',
        credits: 2,
      }),
    });
    assert.equal(createRes.status, 201);

    const oldStaffCookie = await loginAsStaff(ctx.baseUrl, 'sec_staff', 'initialPass1');
    const resetRes = await fetch(`${ctx.baseUrl}/api/users/sec_staff`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ password: 'rotatedPass2' }),
    });
    assert.equal(resetRes.status, 200);

    const oldCookieMe = await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: oldStaffCookie } });
    assert.equal(oldCookieMe.status, 401);

    const staffCookie = await loginAsStaff(ctx.baseUrl, 'sec_staff', 'rotatedPass2');

    // 3. Requests coming from proxied router pages (/r/<code>/) MUST NOT invoke panel APIs
    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({ customerName: 'Security Router' }),
      })
    ).json();

    const routerAbuseRes = await fetch(`${ctx.baseUrl}/api/users`, {
      headers: {
        Cookie: adminCookie,
        Referer: `${ctx.baseUrl}/r/${created.code}/cgi-bin/login.asp`,
      },
    });
    assert.equal(routerAbuseRes.status, 403);

    const crossOriginPost = await fetch(`${ctx.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: staffCookie,
        Origin: 'https://evil-attacker.example',
      },
      body: JSON.stringify({ customerName: 'CSRF' }),
    });
    assert.equal(crossOriginPost.status, 403);

    // 4. Rogue phone passing malicious routerIp (ReDoS/XSS payload) gets sanitized to 192.168.0.1
    const maliciousIp = encodeURIComponent('(((169.254.169.254<script>alert(1)</script>');
    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}&routerIp=${maliciousIp}`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        if (JSON.parse(raw.toString()).type === 'welcome') resolve();
      });
    });

    phoneWs.send(
      JSON.stringify({
        type: 'meta_update',
        meta: { routerIp: '127.0.0.1', deviceModel: '<script>evil</script>Phone' },
      })
    );
    await new Promise((r) => setTimeout(r, 40));

    const liveSession = ctx.store.getByCode(created.code);
    assert.equal(liveSession.phoneMeta.routerIp, '192.168.0.1');
    assert.ok(!liveSession.phoneMeta.deviceModel.includes('<'));

    // Closing phone cleanly releases test cleanup
    phoneWs.close();
  });

  it('supports extended white-label config, notice banner, deep-link landing, telemetry/photo/router-switch & scoped CSV session history', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const superCookie = await loginAsStaff(ctx.baseUrl);

    // 1. Create reseller admin with extended white-label profile & custom URLs
    const createAdminRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({
        username: 'reseller_a',
        displayName: 'Fiber A',
        companyName: 'Reseller A Fiber',
        password: 'password123',
        role: 'admin',
        credits: 5,
      }),
    });
    assert.equal(createAdminRes.status, 201);

    const patchBrandingRes = await fetch(`${ctx.baseUrl}/api/users/reseller_a`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({
        supportPhone: '+919876543210',
        supportWhatsapp: '919876543210',
        speedtestUrl: 'https://sundaram.speedtestcustom.com/',
        selfcareUrl: 'https://selfcare.sundarambroadband.co.in',
        noticeBanner: 'Fiber upgrade in Sector 5',
      }),
    });
    assert.equal(patchBrandingRes.status, 200);

    // Non-HTTPS URL in branding must be rejected
    const badUrlRes = await fetch(`${ctx.baseUrl}/api/users/reseller_a`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ speedtestUrl: 'http://insecure.example.com' }),
    });
    assert.equal(badUrlRes.status, 400);

    // 2. Public app-config & assetlinks
    const appCfgRes = await fetch(`${ctx.baseUrl}/api/app-config`);
    assert.equal(appCfgRes.status, 200);
    const appCfg = await appCfgRes.json();
    assert.equal(appCfg.ok, true);
    assert.equal(appCfg.branding.supportPhone, '+919932978787');
    assert.equal(appCfg.branding.speedtestUrl, 'https://sundaram.speedtestcustom.com/');

    const assetRes = await fetch(`${ctx.baseUrl}/.well-known/assetlinks.json`);
    assert.equal(assetRes.status, 200);
    const assetJson = await assetRes.json();
    assert.ok(Array.isArray(assetJson));
    assert.equal(assetJson[0].target.package_name, 'com.sundarambroadband.remote');

    // 3. Admin notice banner endpoint works for admin
    const adminCookie = await loginAsStaff(ctx.baseUrl, 'reseller_a', 'password123');
    const noticeRes = await fetch(`${ctx.baseUrl}/api/branding/notice`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ noticeBanner: 'Scheduled ONT maintenance 4 PM' }),
    });
    assert.equal(noticeRes.status, 200);

    // Create a session under reseller_a (with CSV formula payload in customerName)
    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ customerName: '=CMD|calc', customerId: 'SUB-99' }),
      })
    ).json();

    // Validate returns extended branding & notice for this code
    const valRes = await fetch(`${ctx.baseUrl}/api/tunnel/validate/${created.code}`);
    assert.equal(valRes.status, 200);
    const valJson = await valRes.json();
    assert.equal(valJson.companyName, 'Reseller A Fiber');
    assert.equal(valJson.supportPhone, '+919876543210');
    assert.equal(valJson.noticeBanner, 'Scheduled ONT maintenance 4 PM');

    // Deep-link landing page renders 1-tap mysundaram://open?code=... link
    const openRes = await fetch(`${ctx.baseUrl}/open/${created.code}`);
    assert.equal(openRes.status, 200);
    const openHtml = await openRes.text();
    assert.ok(openHtml.includes(`mysundaram://open?code=${created.code}`));

    // 4. Phone attaches with signal/band/loss/secondaryRouters + sends valid PNG photo + receives switch_router
    let switchedMsg = null;
    const phoneWs = new WebSocket(
      `${ctx.wsBaseUrl}/ws/phone?code=${created.code}&routerIp=192.168.0.1&rssi=-54&quality=Excellent&band=5%20GHz&linkSpeed=433&loss=0&secondaryRouters=192.168.0.2,127.0.0.1`
    );
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'switch_router') switchedMsg = msg;
      });
    });

    const tinyPngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    phoneWs.send(JSON.stringify({ type: 'router_photo', imageBase64: tinyPngB64, caption: 'PON LED Green' }));
    await new Promise((r) => setTimeout(r, 40));

    const liveSession = ctx.store.getByCode(created.code);
    assert.equal(liveSession.phoneMeta.signalDbm, -54);
    assert.equal(liveSession.phoneMeta.bandLabel, '5 GHz');
    assert.deepEqual(liveSession.phoneMeta.secondaryRouters, ['192.168.0.2']);

    // Photo binary endpoint accessible by owner admin
    const photoRes = await fetch(`${ctx.baseUrl}/api/sessions/${created.code}/photo/0`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(photoRes.status, 200);
    assert.equal(photoRes.headers.get('content-type'), 'image/png');

    // Switch router API forwards switch_router message & rejects non-private IP
    const switchBadRes = await fetch(`${ctx.baseUrl}/api/sessions/${created.code}/target-router`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ routerIp: '169.254.169.254' }),
    });
    assert.equal(switchBadRes.status, 400);

    const switchOkRes = await fetch(`${ctx.baseUrl}/api/sessions/${created.code}/target-router`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ routerIp: '192.168.0.2' }),
    });
    assert.equal(switchOkRes.status, 200);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(switchedMsg && switchedMsg.routerIp, '192.168.0.2');

    // Second unrelated tenant admin B cannot read photo or end session or see reseller_a history
    await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ username: 'reseller_b', password: 'password123', role: 'admin', credits: 2 }),
    });
    const adminBCookie = await loginAsStaff(ctx.baseUrl, 'reseller_b', 'password123');
    const crossPhotoRes = await fetch(`${ctx.baseUrl}/api/sessions/${created.code}/photo/0`, {
      headers: { Cookie: adminBCookie },
    });
    assert.equal(crossPhotoRes.status, 403);

    // 5. End session -> persisted to history & exported CSV with formula neutralization
    const endRes = await fetch(`${ctx.baseUrl}/api/sessions/${created.code}/end`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    assert.equal(endRes.status, 200);

    const histARes = await fetch(`${ctx.baseUrl}/api/sessions/history`, { headers: { Cookie: adminCookie } });
    assert.equal(histARes.status, 200);
    const histA = await histARes.json();
    assert.ok(histA.history.some((h) => h.code === created.code && h.photoCount === 1));

    const histBRes = await fetch(`${ctx.baseUrl}/api/sessions/history`, { headers: { Cookie: adminBCookie } });
    const histB = await histBRes.json();
    assert.equal(histB.history.some((h) => h.code === created.code), false);

    const csvRes = await fetch(`${ctx.baseUrl}/api/sessions/history.csv`, { headers: { Cookie: adminCookie } });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes(`"'=CMD|calc"`), 'CSV must prefix formula-leading cell values');

    phoneWs.close();
  });

  it('supports callback tickets, router brand auto-detection, session extend (+15m), history search, appUpdate & daily non-secret backup', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const superCookie = await loginAsStaff(ctx.baseUrl);
    await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ username: 'tenant_a', password: 'password123', role: 'admin', credits: 3 }),
    });
    await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ username: 'tenant_b', password: 'password123', role: 'admin', credits: 3 }),
    });
    const cookieA = await loginAsStaff(ctx.baseUrl, 'tenant_a', 'password123');
    const cookieB = await loginAsStaff(ctx.baseUrl, 'tenant_b', 'password123');

    const tinyPngB64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    // 1. Submit ticket scoped to tenant_a with diagnostics + PNG photo + XSS attempt in name
    const tktRes = await fetch(`${ctx.baseUrl}/api/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Ramesh <img src=x onerror=alert(1)>',
        phone: '+91 9876543210',
        issue: 'No Internet / Red LOS',
        notes: 'Red LOS blinking since morning',
        resellerAdmin: 'tenant_a',
        photoBase64: tinyPngB64,
        diagnostics: { wifiName: 'HomeFiber', routerIp: '192.168.1.1', signalDbm: -61, packetLossPct: 0 },
      }),
    });
    assert.equal(tktRes.status, 201);
    const tktJson = await tktRes.json();
    const ticketId = tktJson.ticket.id;
    assert.ok(!tktJson.ticket.customerName.includes('<'));

    // Tenant isolation: tenant_b cannot see, read photo, or issue code for tenant_a ticket
    const listB = await (await fetch(`${ctx.baseUrl}/api/tickets`, { headers: { Cookie: cookieB } })).json();
    assert.equal(listB.tickets.length, 0);
    assert.equal((await fetch(`${ctx.baseUrl}/api/tickets/${ticketId}/photo`, { headers: { Cookie: cookieB } })).status, 403);
    assert.equal((await fetch(`${ctx.baseUrl}/api/tickets/${ticketId}/create-code`, { method: 'POST', headers: { Cookie: cookieB } })).status, 403);

    // Owner tenant_a sees ticket & photo, issues 6-digit code
    assert.equal((await fetch(`${ctx.baseUrl}/api/tickets/${ticketId}/photo`, { headers: { Cookie: cookieA } })).status, 200);
    const issueRes = await fetch(`${ctx.baseUrl}/api/tickets/${ticketId}/create-code`, {
      method: 'POST',
      headers: { Cookie: cookieA },
    });
    assert.equal(issueRes.status, 201);
    const issueJson = await issueRes.json();
    const code = issueJson.session.code;
    assert.equal(issueJson.ticket.status, 'in_progress');
    assert.equal(issueJson.ticket.assignedCode, code);

    // 2. Attach phone, detect GX / Realtek ONT brand via proxy, extend session max 2x
    let extendedEvents = 0;
    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${code}`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'session_extended') extendedEvents++;
        if (msg.type === 'http_request') {
          phoneWs.send(
            JSON.stringify({
              type: 'http_response',
              reqId: msg.reqId,
              status: 200,
              headers: { 'content-type': 'text/html' },
              bodyBase64: Buffer.from('<html><title>GX Titanium ONT</title><body><form action="/boaform/login"></form></body></html>').toString('base64'),
            })
          );
        }
      });
    });

    await fetch(`${ctx.baseUrl}/r/${code}/cgi-bin/login.asp`, { headers: { Cookie: cookieA } });
    assert.equal(ctx.store.getByCode(code).phoneMeta.routerBrand, 'GX / Realtek ONT');

    assert.equal((await fetch(`${ctx.baseUrl}/api/sessions/${code}/extend`, { method: 'POST', headers: { Cookie: cookieA } })).status, 200);
    assert.equal((await fetch(`${ctx.baseUrl}/api/sessions/${code}/extend`, { method: 'POST', headers: { Cookie: cookieA } })).status, 200);
    assert.equal((await fetch(`${ctx.baseUrl}/api/sessions/${code}/extend`, { method: 'POST', headers: { Cookie: cookieA } })).status, 400);
    assert.equal((await fetch(`${ctx.baseUrl}/api/sessions/${code}/extend`, { method: 'POST', headers: { Cookie: cookieB } })).status, 403);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(extendedEvents, 2);

    // 3. Search history & verify daily backup folder excludes .session_secret
    await fetch(`${ctx.baseUrl}/api/sessions/${code}/end`, { method: 'POST', headers: { Cookie: cookieA } });
    const searchHist = await (await fetch(`${ctx.baseUrl}/api/sessions/history?q=Ramesh&status=ended`, { headers: { Cookie: cookieA } })).json();
    assert.equal(searchHist.history.length, 1);
    const missHist = await (await fetch(`${ctx.baseUrl}/api/sessions/history?q=NoSuchCustomer999`, { headers: { Cookie: cookieA } })).json();
    assert.equal(missHist.history.length, 0);

    const dateKey = new Date().toISOString().slice(0, 10);
    const backupDir = path.join(ctx.tmpDir, 'backups', dateKey);
    assert.equal(fs.existsSync(path.join(backupDir, 'users.json')), true);
    assert.equal(fs.existsSync(path.join(backupDir, '.session_secret')), false);

    // 4. App config returns appUpdate metadata
    const cfg = await (await fetch(`${ctx.baseUrl}/api/app-config`)).json();
    assert.equal(typeof cfg.appUpdate.latestVersionCode, 'number');

    phoneWs.close();
  });

  it('defends against DDoS floods, ticket spam, prototype pollution, type confusion, CSRF, WebSocket floods, oversized bodies & spoofed images', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const superCookie = await loginAsStaff(ctx.baseUrl);

    // 1. Security response headers + frame protection
    const cfgRes = await fetch(`${ctx.baseUrl}/api/app-config`);
    assert.equal(cfgRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(cfgRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(cfgRes.headers.get('cache-control'), 'no-store');
    assert.match(cfgRes.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);

    // 2. Prototype pollution & deeply nested JSON DoS rejected with 400
    const protoRes = await fetch(`${ctx.baseUrl}/api/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"customerName":"Test","phone":"9876543210","__proto__":{"polluted":true}}',
    });
    assert.equal(protoRes.status, 400);
    assert.equal(({}).polluted, undefined);

    let nested = { customerName: 'Deep', phone: '9876543210' };
    for (let i = 0; i < 12; i++) nested = { wrap: nested };
    const deepRes = await fetch(`${ctx.baseUrl}/api/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(nested),
    });
    assert.equal(deepRes.status, 400);

    // 3. NoSQL / JSON Type Confusion on login must return 401 cleanly (no 500)
    const typeConfRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: { $ne: '' }, password: { $ne: '' } }),
    });
    assert.equal(typeConfRes.status, 401);

    // 4. Spoofed non-image file pretending to be JPEG in ticket attachment rejected (400)
    const fakePhotoRes = await fetch(`${ctx.baseUrl}/api/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Bad File',
        phone: '9876543210',
        photoBase64: Buffer.from('<script>alert(1)</script>not-an-image').toString('base64'),
      }),
    });
    assert.equal(fakePhotoRes.status, 400);

    // 5. Cross-origin / router-context abuse on POST /api/tickets blocked with 403
    const routerTicketRes = await fetch(`${ctx.baseUrl}/api/tickets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Referer: `${ctx.baseUrl}/r/123456/` },
      body: JSON.stringify({ customerName: 'Evil', phone: '9876543210' }),
    });
    assert.equal(routerTicketRes.status, 403);

    // 6. Ticket Flood Protection: max 5 per IP per 15 minutes -> 6th hits 429
    let gotTicket429 = false;
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${ctx.baseUrl}/api/tickets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerName: `User ${i}`, phone: '9876543210' }),
      });
      if (r.status === 429) gotTicket429 = true;
    }
    assert.equal(gotTicket429, true);

    // 7. Oversized >64KB JSON login payload rejected with 413 Payload Too Large
    const hugeRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'x'.repeat(80000) }),
    });
    assert.equal(hugeRes.status, 413);

    // 8. Oversized panel WebSocket message > 4096 bytes triggers immediate close code 1009
    const panelWs = new WebSocket(`${ctx.wsBaseUrl}/ws/panel`, {
      headers: { Cookie: superCookie },
    });
    const wsCloseCode = await new Promise((resolve) => {
      panelWs.on('open', () => panelWs.send('A'.repeat(5000)));
      panelWs.on('close', (code) => resolve(code));
    });
    assert.equal(wsCloseCode, 1009);

    // 9. Layer-7 HTTP flood guard (>240 req/min/IP -> 429 Too Many Requests)
    const floodCtx = await startTestServer();
    registerCleanup(floodCtx);
    let gotHttp429 = false;
    for (let batch = 0; batch < 13 && !gotHttp429; batch++) {
      const replies = await Promise.all(
        Array.from({ length: 20 }, () => fetch(`${floodCtx.baseUrl}/api/health`))
      );
      if (replies.some((r) => r.status === 429)) {
        gotHttp429 = true;
      }
    }
    assert.equal(gotHttp429, true);
  });

  it('enforces proxy path traversal guards, CRLF header stripping, URL userinfo rejection, socket timeouts, invalid WS upgrades & zero stack leaks', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const superCookie = await loginAsStaff(ctx.baseUrl);

    // 1. Verify bounded HTTP/TCP socket timeouts (Slowloris mitigation)
    assert.ok(ctx.server.requestTimeout > 0 && ctx.server.requestTimeout <= 30000);
    assert.ok(ctx.server.headersTimeout > 0 && ctx.server.headersTimeout <= 15000);
    assert.ok(ctx.server.keepAliveTimeout > 0 && ctx.server.keepAliveTimeout <= 10000);
    assert.ok(ctx.server.maxHeadersCount > 0 && ctx.server.maxHeadersCount <= 64);

    // 2. Malformed JSON returns JSON 400 with zero internal stack trace / path disclosure
    const malformedRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"username": ',
    });
    assert.equal(malformedRes.status, 400);
    const malformedText = await malformedRes.text();
    assert.ok(!malformedText.includes('node_modules'));
    assert.equal(JSON.parse(malformedText).error, 'Malformed JSON body');

    // 3. Reject URL credential/userinfo spoofing in white-label URLs
    const userinfoRes = await fetch(`${ctx.baseUrl}/api/users/admin`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ speedtestUrl: 'https://sundaram.co.in@evil.example/' }),
    });
    assert.equal(userinfoRes.status, 400);

    // 4. Create session & test proxy path traversal + CRLF header stripping
    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: superCookie },
        body: JSON.stringify({ customerName: 'Header Guard' }),
      })
    ).json();

    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'http_request') {
          phoneWs.send(
            JSON.stringify({
              type: 'http_response',
              reqId: msg.reqId,
              status: 200,
              headers: {
                'content-type': 'text/plain',
                'x-router-note': "ok\r\nX-Injected-Header: forged",
              },
              bodyBase64: Buffer.from('ok').toString('base64'),
            })
          );
        }
      });
    });

    const travEncodedRes = await fetch(`${ctx.baseUrl}/r/${created.code}/sub/..%2Fetc/passwd`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(travEncodedRes.status, 400);

    const rawTravStatus = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: ctx.port,
          method: 'GET',
          path: `/r/${created.code}/%2e%2e/etc/passwd`,
          headers: { Cookie: superCookie },
        },
        (res) => resolve(res.statusCode)
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(rawTravStatus, 400);

    const crlfRes = await fetch(`${ctx.baseUrl}/r/${created.code}/status`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(crlfRes.status, 200);
    assert.equal(crlfRes.headers.get('x-injected-header'), null);
    assert.ok(!(crlfRes.headers.get('x-router-note') || '').includes('\n'));

    // 5. Metacharacters & long query in history search complete fast without SQL/regex errors
    const t0 = Date.now();
    const metaHistRes = await fetch(
      `${ctx.baseUrl}/api/sessions/history?q=${encodeURIComponent("' OR 1=1; -- " + 'a'.repeat(400))}`,
      { headers: { Cookie: superCookie } }
    );
    assert.equal(metaHistRes.status, 200);
    assert.ok(Date.now() - t0 < 200);

    // 6. Unauthorized & unknown WebSocket upgrades fail/destroy immediately
    const unknownWsClosed = await new Promise((resolve) => {
      const wsBad = new WebSocket(`${ctx.wsBaseUrl}/ws/unknown`);
      wsBad.on('error', () => resolve(true));
      wsBad.on('close', () => resolve(true));
    });
    assert.equal(unknownWsClosed, true);

    phoneWs.close();
  });

  it('supports flexible cross-subnet / HTTPS target-router switching, live meta_update & techDisplayName in validate', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const superCookie = await loginAsStaff(ctx.baseUrl);
    await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({
        username: 'tech_rahul',
        displayName: 'Rahul (Field Lead)',
        password: 'password123',
        role: 'staff',
        credits: 5,
      }),
    });
    const rahulCookie = await loginAsStaff(ctx.baseUrl, 'tech_rahul', 'password123');

    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rahulCookie },
        body: JSON.stringify({ customerName: 'Double Router Home' }),
      })
    ).json();

    const validateRes = await fetch(`${ctx.baseUrl}/api/tunnel/validate/${created.code}`);
    assert.equal(validateRes.status, 200);
    const valJson = await validateRes.json();
    assert.equal(valJson.valid, true);
    assert.equal(valJson.techDisplayName, 'Rahul (Field Lead)');

    const switchEvents = [];
    const phoneWs = new WebSocket(
      `${ctx.wsBaseUrl}/ws/phone?code=${created.code}&routerIp=192.168.0.1&wifi=Router2&secondaryRouters=${encodeURIComponent('192.168.1.1:443,192.168.100.1')}`
    );
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'switch_router') switchEvents.push(msg);
      });
    });

    const badTargetRes = await fetch(`${ctx.baseUrl}/api/sessions/${created.code}/target-router`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: rahulCookie },
      body: JSON.stringify({ target: 'https://8.8.8.8:443' }),
    });
    assert.equal(badTargetRes.status, 400);

    const okTargetRes = await fetch(`${ctx.baseUrl}/api/sessions/${created.code}/target-router`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: rahulCookie },
      body: JSON.stringify({ target: 'https://192.168.100.1:8443' }),
    });
    assert.equal(okTargetRes.status, 200);
    const okJson = await okTargetRes.json();
    assert.equal(okJson.routerIp, '192.168.100.1');
    assert.equal(okJson.routerPort, 8443);
    assert.equal(okJson.routerScheme, 'https');

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(switchEvents.length, 1);
    assert.equal(switchEvents[0].routerIp, '192.168.100.1');
    assert.equal(switchEvents[0].routerPort, 8443);
    assert.equal(switchEvents[0].routerScheme, 'https');

    // Simulate customer switching phone Wi-Fi mid-session directly to secondary ONU
    phoneWs.send(
      JSON.stringify({
        type: 'meta_update',
        meta: {
          routerIp: '192.168.1.1',
          routerPort: 80,
          routerScheme: 'http',
          wifiName: 'Optical_ONU_WiFi',
          secondaryRouters: ['192.168.0.1'],
        },
      })
    );
    await new Promise((r) => setTimeout(r, 80));
    const sessionsAfter = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, { headers: { Cookie: rahulCookie } })
    ).json();
    const active = sessionsAfter.sessions.find((s) => s.code === created.code);
    assert.equal(active.phoneMeta.routerIp, '192.168.1.1');
    assert.equal(active.phoneMeta.routerPort, 80);
    assert.equal(active.phoneMeta.routerScheme, 'http');
    assert.equal(active.phoneMeta.wifiName, 'Optical_ONU_WiFi');

    phoneWs.close();
  });

  it('supports rate-limited speedtest probe & tenant-isolated field Wi-Fi/mobile diagnostics reports', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const superCookie = await loginAsStaff(ctx.baseUrl);
    await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({
        username: 'isp_alpha',
        displayName: 'Alpha Broadband',
        companyName: 'Alpha Fiber',
        password: 'password123',
        role: 'admin',
        credits: 5,
      }),
    });
    await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({
        username: 'isp_beta',
        displayName: 'Beta Broadband',
        companyName: 'Beta Fiber',
        password: 'password123',
        role: 'admin',
        credits: 5,
      }),
    });
    const alphaCookie = await loginAsStaff(ctx.baseUrl, 'isp_alpha', 'password123');
    const betaCookie = await loginAsStaff(ctx.baseUrl, 'isp_beta', 'password123');

    // 1. Speedtest probe download + upload + rate limit
    const dlRes = await fetch(`${ctx.baseUrl}/api/speedtest-probe?bytes=65536`);
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(dlBuf.length, 65536);

    const ulRes = await fetch(`${ctx.baseUrl}/api/speedtest-probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.alloc(32768, 0x33),
    });
    assert.equal(ulRes.status, 200);
    const ulJson = await ulRes.json();
    assert.equal(ulJson.receivedBytes, 32768);

    let gotProbe429 = false;
    for (let i = 0; i < 28 && !gotProbe429; i++) {
      const r = await fetch(`${ctx.baseUrl}/api/speedtest-probe?bytes=32768`);
      if (r.status === 429) gotProbe429 = true;
    }
    assert.equal(gotProbe429, true);

    // 2. Submit field Wi-Fi Scan + Speedtest + Mobile Signal report for isp_alpha
    const rptRes = await fetch(`${ctx.baseUrl}/api/diagnostics-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Suman Das',
        phone: '9876543210',
        resellerAdmin: 'isp_alpha',
        deviceModel: 'Vivo V30',
        wifi: {
          ssid: 'Alpha_5G',
          gatewayIp: '192.168.1.1',
          rssiDbm: -63,
          quality: 'Good',
          band: '5 GHz',
          linkSpeedMbps: 866,
          downloadMbps: 94.5,
          uploadMbps: 88.2,
          serverPingMs: 14,
        },
        mobile: {
          networkType: '5G NR',
          signalDbm: -88,
          signalLevel: 4,
          downloadMbps: 62.1,
          uploadMbps: 18.4,
          serverPingMs: 26,
        },
        nearbyWifi: [
          { ssid: 'Alpha_5G', band: '5 GHz', channel: 149, rssiDbm: -63, frequencyMhz: 5745 },
          { ssid: 'Neighbor_2G', band: '2.4 GHz', channel: 6, rssiDbm: -75, frequencyMhz: 2437 },
        ],
      }),
    });
    assert.equal(rptRes.status, 201);
    const createdReport = (await rptRes.json()).report;
    assert.ok(createdReport.id.startsWith('RPT-'));
    assert.equal(createdReport.wifi.downloadMbps, 94.5);
    assert.equal(createdReport.mobile.networkType, '5G NR');
    assert.equal(createdReport.nearbyWifi.length, 2);

    // 3. Tenant isolation: isp_beta cannot see or issue code on isp_alpha's report
    const betaList = await (await fetch(`${ctx.baseUrl}/api/diagnostics-reports`, { headers: { Cookie: betaCookie } })).json();
    assert.equal(betaList.reports.length, 0);
    const betaCodeRes = await fetch(`${ctx.baseUrl}/api/diagnostics-reports/${createdReport.id}/create-code`, {
      method: 'POST',
      headers: { Cookie: betaCookie },
    });
    assert.equal(betaCodeRes.status, 403);

    // 4. isp_alpha lists report & issues a 6-digit support code
    const alphaList = await (await fetch(`${ctx.baseUrl}/api/diagnostics-reports`, { headers: { Cookie: alphaCookie } })).json();
    assert.equal(alphaList.reports.length, 1);
    const codeRes = await fetch(`${ctx.baseUrl}/api/diagnostics-reports/${createdReport.id}/create-code`, {
      method: 'POST',
      headers: { Cookie: alphaCookie },
    });
    assert.equal(codeRes.status, 201);
    const codeJson = await codeRes.json();
    assert.match(codeJson.session.code, /^\d{6}$/);
    assert.equal(codeJson.report.assignedCode, codeJson.session.code);
    assert.equal(codeJson.session.remainingCredits, 4);

    // 5. Spam guard (>6 reports / 15 min -> 429)
    let gotReport429 = false;
    for (let i = 0; i < 8 && !gotReport429; i++) {
      const r = await fetch(`${ctx.baseUrl}/api/diagnostics-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerName: `Scan ${i}` }),
      });
      if (r.status === 429) gotReport429 = true;
    }
    assert.equal(gotReport429, true);
  });

  it('supports Mercusys AC12G & TP-Link SPA/frameset routers without blank white screens', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const superCookie = await loginAsStaff(ctx.baseUrl);
    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: superCookie },
        body: JSON.stringify({ customerName: 'Mercusys AC12G Home' }),
      })
    ).json();

    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}&routerIp=192.168.1.1`);
    const seenPaths = [];
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'http_request') {
          seenPaths.push(`${msg.method} ${msg.path}`);
          if (msg.path === '/' && msg.method === 'GET') {
            const html = `<!DOCTYPE html><html><head>
              <title>AC12G</title>
              <meta http-equiv="Content-Security-Policy" content="default-src 'self'">
              <meta content="0;url=/webpages/index.html" http-equiv="refresh">
              <script src="/web-static/su.js" integrity="sha256-deadbeef"></script>
              <script>
                var check = { src: /^http/ };
                var u = "http://mwlogin.net/web-static/app.js";
                $.ajax({ url: "/" });
                location.href = "/login.htm";
              </script>
            </head><body>MERCUSYS AC12G</body></html>`;
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'text/html' },
                bodyBase64: Buffer.from(html).toString('base64'),
              })
            );
          } else if (msg.path === '/web-static/su.js') {
            const js = `var next="http://tplinkwifi.net/userRpm/MenuRpm.htm";var cfg="/web-static/lang.json";var api={url:"/"};`;
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'x-content-type-options': 'nosniff' },
                bodyBase64: Buffer.from(js).toString('base64'),
              })
            );
          } else if (msg.path === '/redir') {
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 302,
                headers: { location: 'http://mwlogin.net/webpages/login.html' },
                bodyBase64: '',
              })
            );
          } else {
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'application/json' },
                bodyBase64: Buffer.from(JSON.stringify({ ok: true, path: msg.path })).toString('base64'),
              })
            );
          }
        }
      });
    });

    // 1. HTML document rewrite preserves inline regex literals, strips CSP/SRI, rewrites meta refresh & JS URLs
    const homeRes = await fetch(`${ctx.baseUrl}/r/${created.code}/`, { headers: { Cookie: superCookie } });
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.ok(!/http-equiv=["']?Content-Security-Policy/i.test(homeHtml));
    assert.ok(!homeHtml.includes('integrity='));
    assert.ok(homeHtml.includes(`url=/r/${created.code}/webpages/index.html`));
    assert.ok(homeHtml.includes(`src="/r/${created.code}/web-static/su.js"`));
    assert.ok(homeHtml.includes('var check = { src: /^http/ };'));
    assert.ok(homeHtml.includes(`"/r/${created.code}/web-static/app.js"`));
    assert.ok(homeHtml.includes(`url: "/r/${created.code}/"`));
    assert.ok(homeHtml.includes(`location.href = "/r/${created.code}/login.htm"`));

    // Verify Mercusys vendor detected automatically
    const sessSnap = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, { headers: { Cookie: superCookie } })
    ).json();
    const active = sessSnap.sessions.find((s) => s.code === created.code);
    assert.equal(active.phoneMeta.routerBrand, 'Mercusys');

    // 2. External JS with missing Content-Type + nosniff gets MIME fixed, nosniff stripped, tplinkwifi.net rewritten
    const jsRes = await fetch(`${ctx.baseUrl}/r/${created.code}/web-static/su.js`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(jsRes.status, 200);
    assert.ok((jsRes.headers.get('content-type') || '').includes('application/javascript'));
    assert.equal(jsRes.headers.get('x-content-type-options'), null);
    const jsText = await jsRes.text();
    assert.ok(jsText.includes(`"/r/${created.code}/userRpm/MenuRpm.htm"`));
    assert.ok(jsText.includes(`"/r/${created.code}/web-static/lang.json"`));
    assert.ok(jsText.includes(`url:"/r/${created.code}/"`));

    // 3. Location redirect pointing to mwlogin.net stays inside /r/<code>/
    const redirRes = await fetch(`${ctx.baseUrl}/r/${created.code}/redir`, {
      headers: { Cookie: superCookie },
      redirect: 'manual',
    });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.get('location'), `${ctx.baseUrl}/r/${created.code}/webpages/login.html`);

    // 4. Root POST /?code=7&asyn=1 & GET / from router referer reach router instead of ISP Panel
    const apiPostRes = await fetch(`${ctx.baseUrl}/?code=7&asyn=1`, {
      method: 'POST',
      headers: {
        Cookie: superCookie,
        Referer: `${ctx.baseUrl}/r/${created.code}/`,
        'Content-Type': 'text/plain',
      },
      body: 'id 1|0,0',
    });
    assert.equal(apiPostRes.status, 200);
    const apiJson = await apiPostRes.json();
    assert.equal(apiJson.path, '/?code=7&asyn=1');

    const rootGetWithRouterRef = await fetch(`${ctx.baseUrl}/`, {
      headers: {
        Cookie: superCookie,
        Referer: `${ctx.baseUrl}/r/${created.code}/`,
      },
      redirect: 'manual',
    });
    assert.equal(rootGetWithRouterRef.status, 200);
    const rootHtml = await rootGetWithRouterRef.text();
    assert.ok(rootHtml.includes('<title>AC12G</title>'));

    // Without router context, GET / still serves ISP Dashboard
    const rootPanelRes = await fetch(`${ctx.baseUrl}/`, { headers: { Cookie: superCookie } });
    const rootPanelHtml = await rootPanelRes.text();
    assert.ok(rootPanelHtml.includes('Remote Router Support'));

    phoneWs.close();
  });

  it('uses opaque rx-* router URLs (hiding 6-digit codes), normalizes double prefixes, sniffs HTML & sets no-store headers', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);
    const superCookie = await loginAsStaff(ctx.baseUrl);
    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: superCookie },
        body: JSON.stringify({ customerName: 'TP-Link Opaque' }),
      })
    ).json();

    assert.match(created.slug, /^rx-[a-f0-9]{16}$/);
    assert.ok(created.routerUrl.endsWith(`/r/${created.slug}/`));
    assert.ok(!created.routerUrl.includes(created.code));

    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}&routerIp=192.168.0.1`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'http_request') {
          if (msg.path === '/cgi?1&5') {
            const html = `<html><head><title>TL-WR840N</title></head><script>var p="/cgi?1&5";</script></html>`;
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: {},
                bodyBase64: Buffer.from(html).toString('base64'),
              })
            );
          } else if (msg.path === '/api/info') {
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'application/json' },
                bodyBase64: Buffer.from(JSON.stringify({ ok: true, model: 'WR840N' })).toString('base64'),
              })
            );
          } else if (msg.path === '/go-https') {
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 302,
                headers: { location: 'http://mwlogin.net/login.htm' },
                bodyBase64: '',
              })
            );
          } else {
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'text/html' },
                bodyBase64: Buffer.from('<html><frameset><frame src="/cgi?1&5"></frameset></html>').toString('base64'),
              })
            );
          }
        }
      });
    });

    // Opaque slug URL preserves slug cookie and frameset <head> shim without exposing 6-digit code
    const rootRes = await fetch(`${ctx.baseUrl}/r/${created.slug}/`, { headers: { Cookie: superCookie } });
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get('cache-control') || '', /no-store/);
    const setCookies = rootRes.headers.getSetCookie
      ? rootRes.headers.getSetCookie()
      : [rootRes.headers.get('set-cookie')];
    const activeCookie = setCookies.find((c) => c && c.startsWith('sb_active_code='));
    assert.ok(activeCookie && activeCookie.includes(`sb_active_code=${created.slug}`));
    const framesetHtml = await rootRes.text();
    assert.ok(framesetHtml.includes('<head><script data-sb-shim="1">'));
    assert.ok(framesetHtml.includes(`src="/r/${created.slug}/cgi?1&5"`));

    // Double-prefixed path & missing Content-Type HTML sniffing + /cgi rewriting
    const dupRes = await fetch(`${ctx.baseUrl}/r/${created.slug}/r/${created.slug}/cgi?1&5`, {
      headers: { Cookie: superCookie },
    });
    assert.equal(dupRes.status, 200);
    assert.ok((dupRes.headers.get('content-type') || '').includes('text/html'));
    const dupHtml = await dupRes.text();
    assert.ok(dupHtml.includes('<title>TL-WR840N</title>'));
    assert.ok(dupHtml.includes(`"/r/${created.slug}/cgi?1&5"`));

    // Fallback /api/info removes panel CSP / X-Frame-Options headers before sending router JSON
    const fallbackApi = await fetch(`${ctx.baseUrl}/api/info`, {
      headers: { Cookie: superCookie, Referer: `${ctx.baseUrl}/r/${created.slug}/` },
    });
    assert.equal(fallbackApi.status, 200);
    assert.equal(fallbackApi.headers.get('x-frame-options'), null);
    assert.equal((await fallbackApi.json()).model, 'WR840N');

    // X-Forwarded-Proto: https preserves https scheme in rewritten Location header
    const httpsRedir = await fetch(`${ctx.baseUrl}/r/${created.slug}/go-https`, {
      headers: { Cookie: superCookie, 'X-Forwarded-Proto': 'https' },
      redirect: 'manual',
    });
    assert.equal(httpsRedir.status, 302);
    assert.ok((httpsRedir.headers.get('location') || '').startsWith(`https://`));
    assert.ok((httpsRedir.headers.get('location') || '').endsWith(`/r/${created.slug}/login.htm`));

    // Verify /panel/app.js enforces no-store cache headers & proxyTraces captured requests
    const appJsRes = await fetch(`${ctx.baseUrl}/panel/app.js?v=1604`, { headers: { Cookie: superCookie } });
    assert.equal(appJsRes.status, 200);
    assert.match(appJsRes.headers.get('cache-control') || '', /no-store/);
    const snapJson = await (await fetch(`${ctx.baseUrl}/api/sessions`, { headers: { Cookie: superCookie } })).json();
    const s = snapJson.sessions.find((x) => x.code === created.code);
    assert.ok(Array.isArray(s.proxyTraces) && s.proxyTraces.some((t) => t.path === '/cgi?1&5' && t.status === 200));

    phoneWs.close();
  });

  it('enforces configurable admin & user portal auto-logout timer, keepalive, logout revocation, and WS expiry', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);
    const superCookie = await loginAsStaff(ctx.baseUrl);

    // 1. Admin creates staff account with custom sessionTimeoutMinutes = 15
    const createRes = await fetch(`${ctx.baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({
        username: 'tech_timer',
        password: 'password123',
        role: 'staff',
        credits: 2,
        sessionTimeoutMinutes: 15,
      }),
    });
    assert.equal(createRes.status, 201);
    const createdUser = (await createRes.json()).user;
    assert.equal(createdUser.sessionTimeoutMinutes, 15);

    // 2. Admin updates tech_timer timeout to 30 minutes
    const adminPatch = await fetch(`${ctx.baseUrl}/api/users/tech_timer`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ sessionTimeoutMinutes: 30 }),
    });
    assert.equal(adminPatch.status, 200);
    assert.equal((await adminPatch.json()).user.sessionTimeoutMinutes, 30);

    // 3. User logs in & updates own timeout to 45 minutes; invalid timeout rejected
    const loginRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tech_timer', password: 'password123' }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = await loginRes.json();
    assert.equal(loginBody.sessionTimeoutMinutes, 30);
    const techCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const badTimeoutRes = await fetch(`${ctx.baseUrl}/api/auth/session-timeout`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: techCookie },
      body: JSON.stringify({ sessionTimeoutMinutes: 2000 }),
    });
    assert.equal(badTimeoutRes.status, 400);

    const selfUpdateRes = await fetch(`${ctx.baseUrl}/api/auth/session-timeout`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: techCookie },
      body: JSON.stringify({ sessionTimeoutMinutes: 45 }),
    });
    assert.equal(selfUpdateRes.status, 200);
    const selfData = await selfUpdateRes.json();
    assert.equal(selfData.user.sessionTimeoutMinutes, 45);
    const updatedCookie = (selfUpdateRes.headers.get('set-cookie') || '').split(';')[0];

    const meRes = await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: updatedCookie } });
    assert.equal(meRes.status, 200);
    assert.equal((await meRes.json()).sessionTimeoutMinutes, 45);

    // 4. Logout revokes session sid immediately (cannot reuse old cookie)
    await fetch(`${ctx.baseUrl}/api/auth/logout`, { method: 'POST', headers: { Cookie: updatedCookie } });
    const afterLogoutMe = await fetch(`${ctx.baseUrl}/api/auth/me`, { headers: { Cookie: updatedCookie } });
    assert.equal(afterLogoutMe.status, 401);

    // 5. Short-TTL server verifies idle expiry auto-logs out HTTP & closes /ws/panel with 4001
    const shortDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-short-ttl-'));
    const shortAuth = new AuthManager({
      dataDir: shortDataDir,
      defaultAdminUser: 'admin',
      defaultAdminPass: 'sundaram@2026',
      sessionTtlMs: 250,
    });
    const shortApp = createAppServer({ auth: shortAuth, dataDir: shortDataDir, enableDailyBackup: false });
    await new Promise((r) => shortApp.server.listen(0, '127.0.0.1', r));
    const shortPort = shortApp.server.address().port;
    const shortBaseUrl = `http://127.0.0.1:${shortPort}`;
    const shortWsUrl = `ws://127.0.0.1:${shortPort}`;

    try {
      const shortCookie = await loginAsStaff(shortBaseUrl, 'admin', 'sundaram@2026');
      const wsClosePromise = new Promise((resolve) => {
        const panelWs = new WebSocket(`${shortWsUrl}/ws/panel`, {
          headers: { Cookie: shortCookie },
        });
        const events = [];
        panelWs.on('message', (raw) => {
          events.push(JSON.parse(raw.toString()).type);
        });
        panelWs.on('close', (code) => {
          resolve({ code, events });
        });
      });

      const keepRes = await fetch(`${shortBaseUrl}/api/auth/keepalive`, {
        method: 'POST',
        headers: { Cookie: shortCookie },
      });
      assert.equal(keepRes.status, 200);
      const refreshedCookie = (keepRes.headers.get('set-cookie') || '').split(';')[0];

      // Let 250ms TTL elapse without refreshing
      await new Promise((r) => setTimeout(r, 340));
      const expiredMe = await fetch(`${shortBaseUrl}/api/auth/me`, {
        headers: { Cookie: refreshedCookie },
      });
      assert.equal(expiredMe.status, 401);

      const wsClosed = await wsClosePromise;
      assert.equal(wsClosed.code, 4001);
      assert.ok(wsClosed.events.includes('session_expired'));
    } finally {
      await new Promise((resolve) => {
        shortApp.wss.clients.forEach((c) => c.close());
        shortApp.wss.close(() => {
          shortApp.store.stop();
          shortApp.server.close(resolve);
        });
      });
      fs.rmSync(shortDataDir, { recursive: true, force: true });
    }
  });

  it('supports cross-domain wildcard SSO launch, root-domain sanitizer, and strips stale 304 cache headers', async () => {
    const ctx = await startTestServer({ wildcardDomain: 'rr.sundaram.test', publicProtocol: 'https' });
    registerCleanup(ctx);

    // Log in from a separate portal host (remote.sundaram.test) — cookie MUST NOT drop
    const loginRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'remote.sundaram.test',
      },
      body: JSON.stringify({ username: 'admin', password: 'sundaram@2026' }),
    });
    assert.equal(loginRes.status, 200);
    const loginCookieHeader = loginRes.headers.get('set-cookie') || '';
    assert.ok(!loginCookieHeader.includes('Domain=.rr.sundaram.test'));
    const staffCookie = loginCookieHeader.split(';')[0];

    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({ customerName: 'AC12G Wildcard' }),
      })
    ).json();

    let forwardedHasIfNoneMatch = false;
    let sawTitleCaseUserAgent = false;
    let sawLowercaseHeader = false;
    let sawCdnCgi = false;
    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}&routerIp=192.168.1.1`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'http_request') {
          if (msg.path && msg.path.startsWith('/cdn-cgi/')) sawCdnCgi = true;
          const keys = Object.keys(msg.headers || {});
          if (keys.some((k) => k === 'if-none-match' || k === 'if-modified-since')) {
            forwardedHasIfNoneMatch = true;
          }
          if (keys.includes('User-Agent')) sawTitleCaseUserAgent = true;
          if (keys.some((k) => k !== canonicalTestCaseCheck(k))) sawLowercaseHeader = true;
          const html = `<html><head><title>AC12G</title><meta http-equiv="Content-Security-Policy" content="default-src 'self'"><script src="http://mwlogin.net/web-static/common.js"></script></head><body>OK</body></html>`;
          phoneWs.send(
            JSON.stringify({
              type: 'http_response',
              reqId: msg.reqId,
              status: 200,
              headers: { 'content-type': 'text/html' },
              bodyBase64: Buffer.from(html).toString('base64'),
            })
          );
        }
      });
    });

    function canonicalTestCaseCheck(name) {
      return name
        .split('-')
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
        .join('-');
    }

    // Launch via /panel/launch/:slug -> redirects to https://rx-....rr.sundaram.test/?sb_launch=...
    const launchRes = await fetch(`${ctx.baseUrl}/panel/launch/${created.slug}`, {
      headers: { Cookie: staffCookie, Host: 'remote.sundaram.test' },
      redirect: 'manual',
    });
    assert.equal(launchRes.status, 302);
    const launchLoc = launchRes.headers.get('location') || '';
    assert.ok(launchLoc.startsWith(`https://${created.slug}.rr.sundaram.test/?sb_launch=`));

    const parsedLaunch = new URL(launchLoc);
    const ssoRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: ctx.port,
          path: `${parsedLaunch.pathname}${parsedLaunch.search}`,
          method: 'GET',
          headers: { Host: parsedLaunch.host },
        },
        (res) => resolve({ status: res.statusCode, headers: res.headers })
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(ssoRes.status, 302);
    assert.equal(ssoRes.headers.location, '/');
    const subCookie = (Array.isArray(ssoRes.headers['set-cookie']) ? ssoRes.headers['set-cookie'][0] : ssoRes.headers['set-cookie']).split(';')[0];

    // Fetch / on wildcard subdomain with stale If-None-Match header
    const wildRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: ctx.port,
          path: '/',
          method: 'GET',
          headers: {
            Host: parsedLaunch.host,
            Cookie: subCookie,
            'If-None-Match': '"old-etag"',
            'User-Agent': 'SundaramTestAgent/1.0',
          },
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode, body }));
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(wildRes.status, 200);
    assert.equal(forwardedHasIfNoneMatch, false);
    assert.equal(sawTitleCaseUserAgent, true);
    assert.equal(sawLowercaseHeader, false);
    assert.ok(!/Content-Security-Policy/i.test(wildRes.body));
    assert.ok(wildRes.body.includes('src="/web-static/common.js"'));
    assert.ok(!wildRes.body.includes('mwlogin.net'));

    // Cloudflare RUM beacons (/cdn-cgi/rum) must return 204 locally without hitting the router
    const cdnWildRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: ctx.port,
          path: '/cdn-cgi/rum?site=test',
          method: 'POST',
          headers: {
            Host: parsedLaunch.host,
            Cookie: subCookie,
            'Content-Type': 'text/plain',
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode }));
        }
      );
      req.on('error', reject);
      req.end('{"rum":1}');
    });
    assert.equal(cdnWildRes.status, 204);

    const cdnRootRes = await fetch(`${ctx.baseUrl}/cdn-cgi/rum?site=test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        Referer: `${ctx.baseUrl}/r/${created.code}/`,
      },
      body: '{"rum":1}',
    });
    assert.equal(cdnRootRes.status, 204);
    assert.equal(sawCdnCgi, false);

    phoneWs.close();
  });

  it('recovers ../ relative router paths from /r/rx-*, normalizes /panel Referer, and keeps login page free of session timer input', async () => {
    const ctx = await startTestServer();
    registerCleanup(ctx);

    const loginHtml = await (await fetch(`${ctx.baseUrl}/panel/login.html`)).text();
    assert.ok(!loginHtml.includes('loginSessionTimeout'));
    assert.ok(!loginHtml.includes('Auto-Logout Session Timer'));

    const panelHtml = await (
      await fetch(`${ctx.baseUrl}/panel/remote`, {
        headers: { Cookie: await loginAsStaff(ctx.baseUrl) },
      })
    ).text();
    assert.ok(panelHtml.includes('topbar-nav'));

    const staffCookie = await loginAsStaff(ctx.baseUrl);
    const created = await (
      await fetch(`${ctx.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: staffCookie },
        body: JSON.stringify({ customerName: 'Mercusys Relative Test' }),
      })
    ).json();

    const seenRequests = [];
    const phoneWs = new WebSocket(`${ctx.wsBaseUrl}/ws/phone?code=${created.code}&routerIp=192.168.1.1`);
    await new Promise((resolve) => {
      phoneWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'welcome') resolve();
        if (msg.type === 'http_request') {
          seenRequests.push({ path: msg.path, headers: msg.headers || {} });
          if (msg.path === '/') {
            const html = `<html><head><title>AC12G</title><link rel="stylesheet" href="../web-static/dynaform/class.css"><script src="../web-static/dynaform/class.js"></script><script>var l = "/local/app.js";</script></head><body>OK</body></html>`;
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'text/html' },
                bodyBase64: Buffer.from(html).toString('base64'),
              })
            );
          } else {
            phoneWs.send(
              JSON.stringify({
                type: 'http_response',
                reqId: msg.reqId,
                status: 200,
                headers: { 'content-type': 'application/javascript' },
                bodyBase64: Buffer.from('window.classLoaded=true;').toString('base64'),
              })
            );
          }
        }
      });
    });

    // 1. Navigating from /panel/remote strips /panel/remote Referer and rewrites root ../web-static & /local
    const rootRes = await fetch(`${ctx.baseUrl}/r/${created.slug}/`, {
      headers: {
        Cookie: staffCookie,
        Referer: `${ctx.baseUrl}/panel/remote`,
      },
    });
    assert.equal(rootRes.status, 200);
    const rootHtml = await rootRes.text();
    const activeCookie = (rootRes.headers.get('set-cookie') || '').split(';')[0];
    assert.equal(seenRequests[0].headers.Referer, 'http://192.168.1.1/');
    assert.ok(rootHtml.includes(`href="/r/${created.slug}/web-static/dynaform/class.css"`));
    assert.ok(rootHtml.includes(`src="/r/${created.slug}/web-static/dynaform/class.js"`));
    assert.ok(rootHtml.includes(`var l = "/r/${created.slug}/local/app.js"`));

    // 2. Dynamic "../web-static/..." hitting /r/web-static/... recovers to /web-static/... instead of 404
    const relRes = await fetch(`${ctx.baseUrl}/r/web-static/dynaform/class.js`, {
      headers: {
        Cookie: `${staffCookie}; ${activeCookie}`,
        Referer: `${ctx.baseUrl}/r/${created.slug}/`,
      },
    });
    assert.equal(relRes.status, 200);
    assert.equal(await relRes.text(), 'window.classLoaded=true;');
    assert.equal(seenRequests[1].path, '/web-static/dynaform/class.js');

    // 3. Invalid session code format still returns 404 (never falls back)
    const badCodeRes = await fetch(`${ctx.baseUrl}/r/999999/test.js`, {
      headers: {
        Cookie: `${staffCookie}; ${activeCookie}`,
        Referer: `${ctx.baseUrl}/r/${created.slug}/`,
      },
    });
    assert.equal(badCodeRes.status, 404);

    phoneWs.close();
  });
});
