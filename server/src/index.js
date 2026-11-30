const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const { WebSocketServer } = require('ws');

const { AuthManager, InsufficientCreditsError, sanitizeHttpsUrl } = require('./auth');
const { SessionStore, isPrivateLanIpv4 } = require('./sessionStore');
const { TicketStore } = require('./ticketStore');
const { ReportStore } = require('./reportStore');
const { runDailyBackup } = require('./backup');
const {
  extractSubdomainSessionId,
  forwardHttpToPhone,
  isRequestHttps,
  stripDuplicateProxyPrefix,
} = require('./proxyHandler');
const { createMockRouterApp } = require('./mockRouter');

function getLanIpAddresses() {
  const ips = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.push(entry.address);
      }
    }
  }
  return ips;
}

function parseCookieValue(cookieHeader, name) {
  if (!cookieHeader) return null;
  const parts = String(cookieHeader).split(';');
  for (const part of parts) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}

function canAccessSession(user, session) {
  if (!user || !session) return false;
  if (user.role === 'super_admin') return true;
  if (user.role === 'admin') {
    return session.createdBy === user.username || session.ownerAdmin === user.username;
  }
  return session.createdBy === user.username;
}

function canAccessTicket(user, ticket) {
  if (!user || !ticket) return false;
  if (user.role === 'super_admin') return true;
  const ticketTenant = String(ticket.ownerAdmin || '').trim().toLowerCase();
  if (user.role === 'admin') {
    return ticketTenant === user.username;
  }
  // Root Sundaram staff (parentAdmin === '') can manage root unassigned ('') tickets;
  // reseller staff can manage ONLY their own reseller admin's tickets.
  return ticketTenant === String(user.parentAdmin || '').trim().toLowerCase();
}

function resolveSessionOwnerAdmin(actor) {
  if (!actor) return '';
  if (actor.role === 'admin') return actor.username;
  if (actor.role === 'staff') return actor.parentAdmin || '';
  return '';
}

function createAppServer(options = {}) {
  const ispName = options.ispName || process.env.ISP_NAME || 'Sundaram Broadband';
  const wildcardDomain = options.wildcardDomain || process.env.PUBLIC_WILDCARD_DOMAIN || '';
  const publicProtocol = options.publicProtocol || process.env.PUBLIC_PROTOCOL || 'http';
  const dataDir = options.dataDir || options.authDataDir || path.join(__dirname, '..', 'data');
  const store = options.store || new SessionStore({ dataDir });
  const auth = options.auth || new AuthManager({ dataDir, defaultCompanyName: ispName });
  const tickets = options.tickets || new TicketStore({ dataDir });
  const reports = options.reports || new ReportStore({ dataDir });
  if (options.enableDailyBackup !== false) {
    runDailyBackup(dataDir);
  }

  const app = express();
  app.set('trust proxy', 1);

  const sanitizeJsonBody = (req, res, next) => {
    const stack = [{ val: req.body, depth: 0 }];
    while (stack.length > 0) {
      const { val, depth } = stack.pop();
      if (!val || typeof val !== 'object') continue;
      if (depth > 8) {
        return res.status(400).json({ error: 'JSON payload nested too deeply' });
      }
      for (const k of Object.getOwnPropertyNames(val)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
          return res.status(400).json({ error: 'Forbidden property name in payload' });
        }
        if (val[k] && typeof val[k] === 'object') {
          stack.push({ val: val[k], depth: depth + 1 });
        }
      }
    }
    return next();
  };

  const rawBodyParser = express.raw({ type: '*/*', limit: '15mb' });
  const jsonParser = [express.json({ limit: '512kb' }), sanitizeJsonBody];
  const smallJsonParser = [express.json({ limit: '64kb' }), sanitizeJsonBody];
  const codeAttempts = new Map();
  const ticketAttempts = new Map();
  const reportAttempts = new Map();
  const speedProbeAttempts = new Map();
  const httpBuckets = new Map();
  const SPEED_PROBE_CHUNK = Buffer.alloc(65536, 0x53);
  const MAX_TRACKED_IPS = 10000;

  function getClientIp(req) {
    const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
    if (cfIp && cfIp.length <= 64) return cfIp;
    return String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
  }

  function pruneOldMapEntries(map, windowMs) {
    if (map.size < MAX_TRACKED_IPS) return;
    const now = Date.now();
    for (const [k, rec] of map) {
      if (now - rec.windowStart > windowMs) {
        map.delete(k);
      }
    }
    if (map.size >= MAX_TRACKED_IPS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  }

  function checkCodeRateLimit(ip) {
    const key = String(ip || 'unknown').slice(0, 64);
    const now = Date.now();
    const rec = codeAttempts.get(key);
    if (!rec) return true;
    if (now - rec.windowStart > 10 * 60 * 1000) {
      codeAttempts.delete(key);
      return true;
    }
    return rec.count < 15;
  }

  function recordCodeFailure(ip) {
    const key = String(ip || 'unknown').slice(0, 64);
    const now = Date.now();
    pruneOldMapEntries(codeAttempts, 10 * 60 * 1000);
    const rec = codeAttempts.get(key);
    if (!rec || now - rec.windowStart > 10 * 60 * 1000) {
      codeAttempts.set(key, { count: 1, windowStart: now });
    } else {
      rec.count += 1;
    }
  }

  function checkAndRecordTicketLimit(ip, limit = 5, windowMs = 15 * 60 * 1000) {
    return checkAndRecordBucket(ticketAttempts, ip, limit, windowMs);
  }

  function checkAndRecordBucket(map, ip, limit, windowMs) {
    const key = String(ip || 'unknown').slice(0, 64);
    const now = Date.now();
    pruneOldMapEntries(map, windowMs);
    const rec = map.get(key);
    if (!rec || now - rec.windowStart > windowMs) {
      map.set(key, { count: 1, windowStart: now });
      return true;
    }
    if (rec.count >= limit) return false;
    rec.count += 1;
    return true;
  }

  // Per-IP HTTP flood guard (protects against basic Layer-7 request floods)
  app.use((req, res, next) => {
    const ip = getClientIp(req);
    const isProxyPath = req.path.startsWith('/r/') || extractSubdomainSessionId(req.get('host'), wildcardDomain);
    const bucketKey = `${isProxyPath ? 'r' : 'p'}:${ip}`;
    const limit = isProxyPath ? 600 : 240;
    const windowMs = 60 * 1000;
    const now = Date.now();

    pruneOldMapEntries(httpBuckets, windowMs);
    const rec = httpBuckets.get(bucketKey);
    if (!rec || now - rec.windowStart > windowMs) {
      httpBuckets.set(bucketKey, { count: 1, windowStart: now });
      return next();
    }
    rec.count += 1;
    if (rec.count > limit) {
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    return next();
  });

  app.use(['/panel', '/api'], (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
    if (req.originalUrl && req.originalUrl.startsWith('/api')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  function isFromRouterContext(req) {
    const referer = String(req.headers.referer || '');
    if (/\/r\/(?:\d{6}|rx-[a-f0-9]+)/i.test(referer)) return true;
    if (extractSubdomainSessionId(req.get('host'), wildcardDomain)) return true;
    return false;
  }

  function isSameOriginMutationValid(req) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const reqHost = String(req.get('host') || '').toLowerCase();
      return Boolean(reqHost && originHost === reqHost);
    } catch {
      return false;
    }
  }

  function getStaffAuth(req) {
    return auth.getAuthInfoFromCookieHeader(req.headers.cookie);
  }

  function getStaffUser(req) {
    const info = getStaffAuth(req);
    return info ? info.user : null;
  }

  function requireStaffApi(req, res, next) {
    if (isFromRouterContext(req)) {
      return res.status(403).json({ error: 'Forbidden from proxied router context' });
    }
    if (!isSameOriginMutationValid(req)) {
      return res.status(403).json({ error: 'Cross-origin request rejected' });
    }
    const info = getStaffAuth(req);
    if (!info) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    req.staffAuth = info;
    req.staffUser = info.user;
    return next();
  }

  function requireAdminOrSuperApi(req, res, next) {
    return requireStaffApi(req, res, () => {
      if (req.staffUser.role !== 'super_admin' && req.staffUser.role !== 'admin') {
        return res.status(403).json({ error: 'Admin or Super Admin access required' });
      }
      return next();
    });
  }

  function requireStaffPage(req, res, next) {
    const info = getStaffAuth(req);
    if (!info) {
      const nextUrl = encodeURIComponent(req.originalUrl || '/panel/remote');
      return res.redirect(302, `/panel/login.html?next=${nextUrl}`);
    }
    req.staffAuth = info;
    req.staffUser = info.user;
    return next();
  }

  // 1. Subdomain reverse-proxy middleware (protected by staff session + tenant ownership)
  app.use((req, res, next) => {
    const subId = extractSubdomainSessionId(req.get('host'), wildcardDomain);
    if (!subId) return next();

    const session = store.getByCodeOrSlug(subId);
    const launchParam = req.query && typeof req.query.sb_launch === 'string' ? req.query.sb_launch : '';
    let user = getStaffUser(req);

    if (launchParam) {
      const launchInfo = auth.verifyWildcardLaunchToken(launchParam, subId);
      if (launchInfo && session && canAccessSession(launchInfo.user, session)) {
        const issued = auth.issueSessionWithMeta(launchInfo.user, launchInfo.ttlMs, {
          sid: launchInfo.sid,
          customLoginTimeout: launchInfo.custom,
        });
        res.setHeader(
          'Set-Cookie',
          auth.buildSessionCookie(issued.token, {
            isHttps: isRequestHttps(req),
            maxAgeMs: issued.ttlMs,
          })
        );
        const qIndex = req.originalUrl.indexOf('?');
        let cleanTarget = '/';
        if (qIndex >= 0) {
          const sp = new URLSearchParams(req.originalUrl.slice(qIndex + 1));
          sp.delete('sb_launch');
          const qs = sp.toString();
          cleanTarget = `${req.path || '/'}${qs ? `?${qs}` : ''}`;
        } else {
          cleanTarget = req.path || '/';
        }
        return res.redirect(302, cleanTarget);
      }
    }

    if (!user) {
      if (req.method === 'GET' && String(req.headers.accept || '').includes('text/html')) {
        const loginBase = wildcardDomain ? `${publicProtocol}://panel.${wildcardDomain}` : '';
        return res.redirect(302, `${loginBase}/panel/login.html`);
      }
      return res.status(401).send('Staff login required.');
    }

    if (!session) {
      return res.status(404).send('Unknown or expired router session.');
    }
    if (!canAccessSession(user, session)) {
      return res.status(403).send('Access denied: session belongs to another company/user.');
    }

    return rawBodyParser(req, res, () =>
      forwardHttpToPhone({
        store,
        session,
        req,
        res,
        targetPath: req.originalUrl || '/',
        prefix: '',
      })
    );
  });

  // 2. Public health check (used by mobile app)
  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      ispName,
      wildcardDomain: wildcardDomain || null,
      host: req.get('host'),
    });
  });

  // 3. Built-in demo router (protected behind login)
  app.use('/demo-router', requireStaffPage, createMockRouterApp());

  // 4. Authentication, Hierarchy User Management & Token Ledger APIs
  app.post('/api/auth/login', smallJsonParser, (req, res) => {
    if (isFromRouterContext(req) || !isSameOriginMutationValid(req)) {
      return res.status(403).json({ error: 'Cross-origin request rejected' });
    }
    const ip = getClientIp(req);
    if (!auth.checkRateLimit(ip)) {
      return res.status(429).json({ error: 'Too many failed login attempts. Try again in 10 minutes.' });
    }

    const { username, password, sessionTimeoutMinutes } = req.body || {};
    const result = auth.authenticateDetailed(username, password);
    if (!result.ok) {
      auth.recordFailure(ip);
      return res.status(401).json({ error: result.error });
    }

    let overrideTtlMs = null;
    let customLoginTimeout = false;
    if (
      sessionTimeoutMinutes !== undefined &&
      sessionTimeoutMinutes !== null &&
      sessionTimeoutMinutes !== ''
    ) {
      try {
        overrideTtlMs = auth.getEffectiveSessionTtlMs(result.user, sessionTimeoutMinutes);
        customLoginTimeout = true;
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    }

    auth.clearFailures(ip);
    const issued = auth.issueSessionWithMeta(result.user, overrideTtlMs, { customLoginTimeout });
    res.setHeader(
      'Set-Cookie',
      auth.buildSessionCookie(issued.token, {
        isHttps: isRequestHttps(req),
        wildcardDomain,
        requestHost: req.get('host'),
        maxAgeMs: issued.ttlMs,
      })
    );
    return res.json({
      ok: true,
      user: result.user,
      sessionExpiresAt: issued.exp,
      sessionTimeoutMinutes: issued.sessionTimeoutMinutes,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const info = getStaffAuth(req);
    if (info && info.sid) {
      auth.revokeSession(info.sid);
    }
    res.setHeader(
      'Set-Cookie',
      auth.buildClearCookie({
        isHttps: isRequestHttps(req),
        wildcardDomain,
        requestHost: req.get('host'),
      })
    );
    return res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const info = getStaffAuth(req);
    if (!info) return res.status(401).json({ authenticated: false });
    return res.json({
      authenticated: true,
      user: info.user,
      sessionExpiresAt: info.exp,
      sessionTimeoutMinutes: info.sessionTimeoutMinutes,
    });
  });

  app.post('/api/auth/keepalive', requireStaffApi, (req, res) => {
    const freshUser = auth.getPublicUser(req.staffUser.username);
    if (!freshUser || !freshUser.active) {
      return res.status(401).json({ error: 'Account inactive or suspended' });
    }
    const overrideTtlMs = req.staffAuth.custom ? req.staffAuth.ttlMs : null;
    const issued = auth.issueSessionWithMeta(freshUser, overrideTtlMs, {
      sid: req.staffAuth.sid,
      customLoginTimeout: Boolean(req.staffAuth.custom),
    });
    res.setHeader(
      'Set-Cookie',
      auth.buildSessionCookie(issued.token, {
        isHttps: isRequestHttps(req),
        wildcardDomain,
        requestHost: req.get('host'),
        maxAgeMs: issued.ttlMs,
      })
    );
    return res.json({
      ok: true,
      sessionExpiresAt: issued.exp,
      sessionTimeoutMinutes: issued.sessionTimeoutMinutes,
    });
  });

  app.patch('/api/auth/session-timeout', requireStaffApi, smallJsonParser, (req, res) => {
    try {
      const updated = auth.updateOwnSessionTimeout(
        req.staffUser.username,
        (req.body || {}).sessionTimeoutMinutes
      );
      const issued = auth.issueSessionWithMeta(updated, null, {
        sid: req.staffAuth.sid,
        customLoginTimeout: false,
      });
      res.setHeader(
        'Set-Cookie',
        auth.buildSessionCookie(issued.token, {
          isHttps: isRequestHttps(req),
          wildcardDomain,
          requestHost: req.get('host'),
          maxAgeMs: issued.ttlMs,
        })
      );
      return res.json({
        ok: true,
        user: updated,
        sessionExpiresAt: issued.exp,
        sessionTimeoutMinutes: issued.sessionTimeoutMinutes,
      });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/auth/password', requireStaffApi, smallJsonParser, (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body || {};
      auth.changePassword(req.staffUser.username, currentPassword, newPassword);
      return res.json({ ok: true });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/users', requireAdminOrSuperApi, (req, res) => {
    res.json({ users: auth.listVisibleUsers(req.staffUser) });
  });

  app.post('/api/users', requireAdminOrSuperApi, jsonParser, (req, res) => {
    try {
      const created = auth.createUser(req.body || {}, req.staffUser);
      return res.status(201).json({ user: created });
    } catch (err) {
      const status = err instanceof InsufficientCreditsError ? 402 : 400;
      return res.status(status).json({ error: err.message });
    }
  });

  app.post('/api/users/:username/credits', requireAdminOrSuperApi, jsonParser, (req, res) => {
    try {
      const { amount, reason } = req.body || {};
      const result = auth.adjustCredits(
        req.params.username,
        amount,
        reason,
        req.staffUser
      );
      return res.json(result);
    } catch (err) {
      const status = err instanceof InsufficientCreditsError ? 402 : 400;
      return res.status(status).json({ error: err.message });
    }
  });

  app.patch('/api/users/:username', requireAdminOrSuperApi, jsonParser, (req, res) => {
    try {
      const updated = auth.updateUser(req.params.username, req.body || {}, req.staffUser);
      return res.json({ user: updated });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/users/:username', requireAdminOrSuperApi, (req, res) => {
    try {
      auth.deleteUser(req.params.username, req.staffUser);
      return res.json({ deleted: true });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/credits/ledger', requireStaffApi, (req, res) => {
    res.json({ entries: auth.getLedger(req.staffUser, req.query.username) });
  });

  app.patch('/api/branding/notice', requireAdminOrSuperApi, jsonParser, (req, res) => {
    try {
      const updated = auth.updateNoticeBanner(req.staffUser, (req.body || {}).noticeBanner);
      return res.json({ user: updated });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  // 5. Protected ISP Panel Session APIs (3-tier isolation + 1 token per code)
  app.get('/api/sessions/history', requireStaffApi, (req, res) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 300)));
    const q = String(req.query.q || '').trim().slice(0, 80);
    const status = String(req.query.status || '').trim().slice(0, 20);
    const visible = store
      .getHistory({ limit: 2000, q, status })
      .filter((h) => canAccessSession(req.staffUser, h))
      .slice(0, limit);
    res.json({ history: visible });
  });

  app.get('/api/sessions/history.csv', requireStaffApi, (req, res) => {
    const visible = store.getHistory({ limit: 500 }).filter((h) => canAccessSession(req.staffUser, h));
    const safeCell = (val) => {
      let s = String(val ?? '').replace(/\r?\n/g, ' ');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = [
      'Code',
      'Customer',
      'Customer ID',
      'Staff',
      'Company Admin',
      'Status',
      'End Reason',
      'Router IP',
      'Wi-Fi Name',
      'Signal dBm',
      'Band',
      'Path',
      'Bytes',
      'Photos',
      'Created At',
      'Ended At',
    ].join(',');
    const rows = visible.map((h) =>
      [
        h.code,
        h.customerName,
        h.customerId,
        h.createdBy,
        h.ownerAdmin,
        h.status,
        h.endReason,
        h.routerIp,
        h.wifiName,
        h.signalDbm ?? '',
        h.bandLabel,
        h.internetPath,
        h.bytesUsed || 0,
        h.photoCount || 0,
        h.createdAt ? new Date(h.createdAt).toISOString() : '',
        h.endedAt ? new Date(h.endedAt).toISOString() : '',
      ]
        .map(safeCell)
        .join(',')
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="sundaram-session-history.csv"');
    res.send([header, ...rows].join('\n'));
  });

  app.get('/api/sessions', requireStaffApi, (req, res) => {
    const visible = store.listPublicSessions().filter((s) => canAccessSession(req.staffUser, s));
    res.json({
      ispName,
      wildcardDomain: wildcardDomain || null,
      lanIps: getLanIpAddresses(),
      user: auth.getPublicUser(req.staffUser.username),
      sessions: visible.map((s) => ({
        ...s,
        routerUrl: buildRouterUrl(req, s, { wildcardDomain, publicProtocol }),
      })),
    });
  });

  app.post('/api/sessions', requireStaffApi, smallJsonParser, (req, res) => {
    const { customerName, customerId } = req.body || {};
    const actor = auth.getPublicUser(req.staffUser.username);
    if (!actor || !actor.active) {
      return res.status(403).json({ error: 'Account inactive or suspended' });
    }
    if (actor.role !== 'super_admin' && (actor.credits || 0) < 1) {
      return res.status(402).json({
        code: 'INSUFFICIENT_CREDITS',
        error: 'Insufficient tokens (0 left). Contact your Admin or Super Admin to add tokens.',
      });
    }

    const session = store.createSession({
      customerName,
      customerId,
      createdBy: actor.username,
      ownerAdmin: resolveSessionOwnerAdmin(actor),
    });

    try {
      const { remainingCredits } = auth.consumeCreditForSession(
        actor.username,
        `Code ${session.code} — ${session.customerName}`
      );
      const pub = store.toPublicSession(session);
      return res.status(201).json({
        ...pub,
        remainingCredits,
        routerUrl: buildRouterUrl(req, pub, { wildcardDomain, publicProtocol }),
      });
    } catch (err) {
      store.deleteSession(session.code);
      if (err instanceof InsufficientCreditsError) {
        return res.status(402).json({ code: 'INSUFFICIENT_CREDITS', error: err.message });
      }
      return res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/sessions/:code/end', requireStaffApi, (req, res) => {
    const existing = store.getByCode(req.params.code);
    if (!existing) return res.status(404).json({ error: 'Session not found' });
    if (!canAccessSession(req.staffUser, existing)) {
      return res.status(403).json({ error: 'Forbidden: session belongs to another account' });
    }
    const ended = store.endSession(
      req.params.code,
      `Ended by ${req.staffUser.username}`
    );
    return res.json(store.toPublicSession(ended));
  });

  app.delete('/api/sessions/:code', requireStaffApi, (req, res) => {
    const existing = store.getByCode(req.params.code);
    if (!existing) return res.status(404).json({ error: 'Session not found' });
    if (!canAccessSession(req.staffUser, existing)) {
      return res.status(403).json({ error: 'Forbidden: session belongs to another account' });
    }
    store.deleteSession(req.params.code);
    return res.json({ deleted: true });
  });

  app.get('/api/sessions/:code/photo/:index', requireStaffApi, (req, res) => {
    const existing = store.getByCode(req.params.code);
    if (!existing) return res.status(404).end();
    if (!canAccessSession(req.staffUser, existing)) {
      return res.status(403).end();
    }
    const photo = store.getRouterPhoto(req.params.code, req.params.index);
    if (!photo) return res.status(404).end();
    res.setHeader('Content-Type', photo.mime);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(photo.buffer);
  });

  app.post('/api/sessions/:code/target-router', requireStaffApi, smallJsonParser, (req, res) => {
    const existing = store.getByCode(req.params.code);
    if (!existing || existing.status !== 'connected' || !existing.ws || existing.ws.readyState !== 1) {
      return res.status(404).json({ error: 'Connected session not found' });
    }
    if (!canAccessSession(req.staffUser, existing)) {
      return res.status(403).json({ error: 'Forbidden: session belongs to another account' });
    }
    const body = req.body || {};
    const rawTarget = String(body.target || body.routerIp || '').trim();
    let parsedScheme = body.routerScheme === 'https' ? 'https' : 'http';
    let targetIp = rawTarget;
    let parsedPort = body.routerPort !== undefined ? Number(body.routerPort) : NaN;

    const urlMatch = rawTarget.match(/^(?:(https?):\/\/)?(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?\/?$/i);
    if (urlMatch) {
      if (urlMatch[1]) parsedScheme = urlMatch[1].toLowerCase() === 'https' ? 'https' : 'http';
      targetIp = urlMatch[2];
      if (urlMatch[3] && !Number.isFinite(parsedPort)) parsedPort = Number(urlMatch[3]);
    }
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      parsedPort = parsedScheme === 'https' ? 443 : 80;
    }

    if (!isPrivateLanIpv4(targetIp)) {
      return res.status(400).json({ error: 'Target must be a valid private LAN IPv4 address (192.168.x.x / 10.x.x.x / 172.16-31.x.x)' });
    }

    store.updatePhoneMeta(req.params.code, {
      routerIp: targetIp,
      routerPort: parsedPort,
      routerScheme: parsedScheme,
      routerBrand: '',
    });
    store.addActivity(existing, `Target router switched to ${parsedScheme}://${targetIp}:${parsedPort}`);
    existing.ws.send(
      JSON.stringify({
        type: 'switch_router',
        routerIp: targetIp,
        routerPort: parsedPort,
        routerScheme: parsedScheme,
      })
    );
    return res.json({ ok: true, routerIp: targetIp, routerPort: parsedPort, routerScheme: parsedScheme });
  });

  app.post('/api/sessions/:code/extend', requireStaffApi, (req, res) => {
    const existing = store.getByCode(req.params.code);
    if (!existing || existing.status === 'ended') {
      return res.status(404).json({ error: 'Active session not found' });
    }
    if (!canAccessSession(req.staffUser, existing)) {
      return res.status(403).json({ error: 'Forbidden: session belongs to another account' });
    }
    try {
      const updated = store.extendSession(req.params.code, 15);
      return res.json({ ok: true, session: store.toPublicSession(updated) });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  // Customer Support Callback & Ticket Queue (Rate-limited, Tenant-Isolated)
  app.post('/api/tickets', jsonParser, (req, res) => {
    if (isFromRouterContext(req) || !isSameOriginMutationValid(req)) {
      return res.status(403).json({ error: 'Forbidden request context' });
    }
    const ip = getClientIp(req);
    if (!checkAndRecordTicketLimit(ip)) {
      return res.status(429).json({ error: 'Too many ticket requests submitted. Please wait 15 minutes or call support.' });
    }
    try {
      const body = req.body || {};
      const resolvedAdmin = auth.resolveAdminUsername(body.resellerAdmin);
      const ticket = tickets.createTicket({
        ...body,
        ownerAdmin: resolvedAdmin,
      });
      return res.status(201).json({ ok: true, ticket });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/tickets', requireStaffApi, (req, res) => {
    const visible = tickets.listPublicTickets().filter((t) => canAccessTicket(req.staffUser, t));
    res.json({ tickets: visible });
  });

  app.get('/api/tickets/:id/photo', requireStaffApi, (req, res) => {
    const existing = tickets.getById(req.params.id);
    if (!existing) return res.status(404).end();
    if (!canAccessTicket(req.staffUser, existing)) return res.status(403).end();
    const photo = tickets.getPhoto(req.params.id);
    if (!photo) return res.status(404).end();
    res.setHeader('Content-Type', photo.mime);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(photo.buffer);
  });

  app.patch('/api/tickets/:id/status', requireStaffApi, smallJsonParser, (req, res) => {
    const existing = tickets.getById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Ticket not found' });
    if (!canAccessTicket(req.staffUser, existing)) {
      return res.status(403).json({ error: 'Forbidden: ticket belongs to another tenant' });
    }
    try {
      const updated = tickets.updateStatus(req.params.id, (req.body || {}).status);
      return res.json({ ok: true, ticket: updated });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/tickets/:id/create-code', requireStaffApi, (req, res) => {
    const existing = tickets.getById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Ticket not found' });
    if (!canAccessTicket(req.staffUser, existing)) {
      return res.status(403).json({ error: 'Forbidden: ticket belongs to another tenant' });
    }

    const actor = auth.getPublicUser(req.staffUser.username);
    if (!actor || !actor.active) {
      return res.status(403).json({ error: 'Account inactive or suspended' });
    }
    if (actor.role !== 'super_admin' && (actor.credits || 0) < 1) {
      return res.status(402).json({
        code: 'INSUFFICIENT_CREDITS',
        error: 'Insufficient tokens (0 left). Contact your Admin or Super Admin to add tokens.',
      });
    }

    const session = store.createSession({
      customerName: existing.customerName,
      customerId: existing.phone,
      createdBy: actor.username,
      ownerAdmin: resolveSessionOwnerAdmin(actor),
    });

    try {
      const { remainingCredits } = auth.consumeCreditForSession(
        actor.username,
        `Ticket ${existing.id} -> Code ${session.code}`
      );
      const updatedTicket = tickets.assignCode(existing.id, session.code, actor.username);
      const pub = store.toPublicSession(session);
      return res.status(201).json({
        ok: true,
        ticket: updatedTicket,
        session: {
          ...pub,
          remainingCredits,
          routerUrl: buildRouterUrl(req, pub, { wildcardDomain, publicProtocol }),
        },
      });
    } catch (err) {
      store.deleteSession(session.code);
      if (err instanceof InsufficientCreditsError) {
        return res.status(402).json({ code: 'INSUFFICIENT_CREDITS', error: err.message });
      }
      return res.status(400).json({ error: err.message });
    }
  });

  // Built-in Rate-Limited ISP Speedtest Probe (<= 2 MB) & Field Diagnostics Fetcher Reports
  app.get('/api/speedtest-probe', (req, res) => {
    const ip = getClientIp(req);
    if (!checkAndRecordBucket(speedProbeAttempts, ip, 25, 5 * 60 * 1000)) {
      return res.status(429).json({ error: 'Speedtest probe rate limit exceeded. Wait a few minutes.' });
    }
    const rawBytes = Number(req.query.bytes || 1048576);
    const totalBytes = Math.min(2 * 1024 * 1024, Math.max(32768, Number.isFinite(rawBytes) ? Math.floor(rawBytes) : 1048576));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(totalBytes));
    res.setHeader('Cache-Control', 'no-store');
    let remaining = totalBytes;
    while (remaining > 0) {
      const size = Math.min(remaining, SPEED_PROBE_CHUNK.length);
      res.write(size === SPEED_PROBE_CHUNK.length ? SPEED_PROBE_CHUNK : SPEED_PROBE_CHUNK.subarray(0, size));
      remaining -= size;
    }
    return res.end();
  });

  app.post('/api/speedtest-probe', express.raw({ type: '*/*', limit: '2mb' }), (req, res) => {
    const ip = getClientIp(req);
    if (!checkAndRecordBucket(speedProbeAttempts, ip, 25, 5 * 60 * 1000)) {
      return res.status(429).json({ error: 'Speedtest probe rate limit exceeded. Wait a few minutes.' });
    }
    const receivedBytes = Buffer.isBuffer(req.body) ? req.body.length : 0;
    return res.json({ ok: true, receivedBytes });
  });

  app.post('/api/diagnostics-report', smallJsonParser, (req, res) => {
    if (isFromRouterContext(req) || !isSameOriginMutationValid(req)) {
      return res.status(403).json({ error: 'Forbidden request context' });
    }
    const ip = getClientIp(req);
    if (!checkAndRecordBucket(reportAttempts, ip, 6, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many diagnostics reports sent. Please wait 15 minutes.' });
    }
    try {
      const body = req.body || {};
      const resolvedAdmin = auth.resolveAdminUsername(body.resellerAdmin);
      const report = reports.createReport({
        ...body,
        ownerAdmin: resolvedAdmin,
      });
      return res.status(201).json({ ok: true, report });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/diagnostics-reports', requireStaffApi, (req, res) => {
    const visible = reports.listPublicReports().filter((r) => canAccessTicket(req.staffUser, r));
    res.json({ reports: visible });
  });

  app.post('/api/diagnostics-reports/:id/create-code', requireStaffApi, (req, res) => {
    const existing = reports.getById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Diagnostics report not found' });
    if (!canAccessTicket(req.staffUser, existing)) {
      return res.status(403).json({ error: 'Forbidden: report belongs to another tenant' });
    }
    const actor = auth.getPublicUser(req.staffUser.username);
    if (!actor || !actor.active) {
      return res.status(403).json({ error: 'Account inactive or suspended' });
    }
    if (actor.role !== 'super_admin' && (actor.credits || 0) < 1) {
      return res.status(402).json({
        code: 'INSUFFICIENT_CREDITS',
        error: 'Insufficient tokens (0 left). Contact your Admin or Super Admin to add tokens.',
      });
    }
    const session = store.createSession({
      customerName: existing.customerName,
      customerId: existing.phone,
      createdBy: actor.username,
      ownerAdmin: resolveSessionOwnerAdmin(actor),
    });
    try {
      const { remainingCredits } = auth.consumeCreditForSession(
        actor.username,
        `Report ${existing.id} -> Code ${session.code}`
      );
      const updatedReport = reports.assignCode(existing.id, session.code);
      const pub = store.toPublicSession(session);
      return res.status(201).json({
        ok: true,
        report: updatedReport,
        session: {
          ...pub,
          remainingCredits,
          routerUrl: buildRouterUrl(req, pub, { wildcardDomain, publicProtocol }),
        },
      });
    } catch (err) {
      store.deleteSession(session.code);
      if (err instanceof InsufficientCreditsError) {
        return res.status(402).json({ code: 'INSUFFICIENT_CREDITS', error: err.message });
      }
      return res.status(400).json({ error: err.message });
    }
  });

  // Public Customer App Config, Deep Link Landing Page & Android Asset Links
  app.get('/api/app-config', (_req, res) => {
    const b = auth.getPublicPlatformBranding();
    let updateUrl = '';
    try {
      updateUrl = process.env.APP_UPDATE_URL ? sanitizeHttpsUrl(process.env.APP_UPDATE_URL) : '';
    } catch {
      updateUrl = '';
    }
    const latestCode = Number(process.env.APP_LATEST_VERSION_CODE || 11);
    const latestName = String(process.env.APP_LATEST_VERSION_NAME || '1.6.0').slice(0, 24);
    res.json({
      ok: true,
      branding: {
        companyName: b.companyName,
        supportPhone: b.supportPhone,
        supportWhatsapp: b.supportWhatsapp,
        selfcareUrl: b.selfcareUrl,
        plansUrl: b.plansUrl,
        tvOttUrl: b.tvOttUrl,
        speedtestUrl: b.speedtestUrl,
        noticeBanner: b.noticeBanner,
      },
      appUpdate: {
        latestVersionCode: Number.isFinite(latestCode) ? latestCode : 10,
        latestVersionName: latestName,
        updateUrl,
      },
    });
  });

  app.get('/.well-known/assetlinks.json', (_req, res) => {
    res.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'com.sundarambroadband.remote',
          sha256_cert_fingerprints: [
            'A3:C5:7D:05:98:A4:C6:F4:FA:DB:4B:2B:11:1B:95:53:9C:C3:9F:29:05:22:6E:17:1F:33:A1:E3:84:94:26:82',
          ],
        },
      },
    ]);
  });

  app.get('/open/:code', (req, res) => {
    const cleanCode = String(req.params.code || '').trim();
    const validFormat = /^\d{6}$/.test(cleanCode);
    const session = validFormat ? store.getByCode(cleanCode) : null;
    const active = Boolean(session && session.status !== 'ended');
    const branding = active ? auth.resolveEffectiveBranding(session.createdBy) : auth.getPublicPlatformBranding();
    const esc = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const companySafe = esc(branding.companyName || 'Sundaram Broadband');
    const codeSafe = validFormat ? cleanCode : '';
    const appUri = `mysundaram://open?code=${encodeURIComponent(codeSafe)}`;
    const intentUri = `intent://open?code=${encodeURIComponent(codeSafe)}#Intent;scheme=mysundaram;package=com.sundarambroadband.remote;end`;

    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Open Support Session — ${companySafe}</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0B1220; color: #F8FAFC; display: grid; place-items: center; min-height: 100vh; padding: 20px; }
    .card { max-width: 420px; width: 100%; background: #141E33; border: 1px solid #273654; border-radius: 18px; padding: 26px; text-align: center; }
    h1 { font-size: 20px; margin: 12px 0 6px; }
    p { color: #94A3B8; font-size: 14px; line-height: 1.5; margin: 6px 0 18px; }
    .code { font-family: monospace; font-size: 30px; font-weight: 800; letter-spacing: 6px; background: #0F172A; border: 1px solid #273654; padding: 12px 16px; border-radius: 12px; margin: 14px 0; color: #38BDF8; }
    .btn { display: block; text-decoration: none; background: #1D74FF; color: #fff; font-weight: 700; padding: 14px 18px; border-radius: 12px; margin-top: 12px; }
    .sub { font-size: 12.5px; color: #64748B; margin-top: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <img src="/panel/assets/logo-icon.png" alt="Logo" width="56" height="56" style="border-radius:12px;" />
    <h1>${companySafe} Support</h1>
    ${
      active
        ? `<p>Tap below to open the <strong>My Sundaram</strong> app with your 6-digit support code filled in automatically.</p>
           <div class="code">${esc(codeSafe.slice(0, 3) + ' ' + codeSafe.slice(3))}</div>
           <a class="btn" href="${intentUri}">Open My Sundaram App</a>
           <p class="sub">If the app doesn't open, open <strong>My Sundaram</strong> manually and enter code <strong>${esc(codeSafe)}</strong>.</p>`
        : `<p>This support code link is invalid or has expired. Please ask your technician for a new 6-digit code.</p>`
    }
  </div>
  ${active ? `<script>setTimeout(function(){ window.location.href = ${JSON.stringify(appUri)}; }, 250);</script>` : ''}
</body>
</html>`);
  });

  // Public Customer App Endpoints: validate code & return company branding for that code
  app.get('/api/tunnel/validate/:code', (req, res) => {
    const ip = getClientIp(req);
    if (!checkCodeRateLimit(ip)) {
      return res.status(429).json({ valid: false, error: 'Too many attempts. Try again later.' });
    }
    const cleanCode = String(req.params.code || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      recordCodeFailure(ip);
      return res.status(400).json({ valid: false, error: 'Invalid code format' });
    }
    const session = store.getByCode(cleanCode);
    if (!session || session.status === 'ended' || session.phoneClaimed) {
      recordCodeFailure(ip);
      return res.status(404).json({ valid: false, error: 'Invalid or expired 6-digit code' });
    }
    const branding = auth.resolveEffectiveBranding(session.createdBy);
    const creator = auth.getPublicUser(session.createdBy);
    const techDisplayName = (creator && creator.displayName) || session.createdBy;
    return res.json({
      valid: true,
      ispName: branding.companyName,
      companyName: branding.companyName,
      techDisplayName,
      hasCustomLogo: Boolean(branding.logoDataUrl),
      durationMinutes: store.durationMinutes,
      supportPhone: branding.supportPhone,
      supportWhatsapp: branding.supportWhatsapp,
      selfcareUrl: branding.selfcareUrl,
      plansUrl: branding.plansUrl,
      tvOttUrl: branding.tvOttUrl,
      speedtestUrl: branding.speedtestUrl,
      noticeBanner: branding.noticeBanner,
    });
  });

  app.get('/api/branding/logo/:code', (req, res) => {
    const cleanCode = String(req.params.code || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      return res.status(400).end();
    }
    const session = store.getByCode(cleanCode);
    if (!session || session.status === 'ended') {
      return res.status(404).end();
    }
    const branding = auth.resolveEffectiveBranding(session.createdBy);
    if (!branding.logoDataUrl) {
      return res.status(404).end();
    }
    const match = branding.logoDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i);
    if (!match) return res.status(404).end();

    const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const imgBuf = Buffer.from(match[2], 'base64');
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(imgBuf);
  });

  // Cross-domain SSO launcher when PUBLIC_WILDCARD_DOMAIN is enabled (or clean redirect to /r/rx-...)
  app.get('/panel/launch/:code', requireStaffPage, (req, res) => {
    const session = store.getByCodeOrSlug(req.params.code);
    if (!session) {
      return res.status(404).send('Invalid or expired session code.');
    }
    if (!canAccessSession(req.staffUser, session)) {
      return res.status(403).send('Access denied: session belongs to another company/user.');
    }
    if (wildcardDomain) {
      const launchToken = auth.issueWildcardLaunchToken(req.staffAuth, session.slug);
      const effectiveProto =
        process.env.PUBLIC_PROTOCOL || (isRequestHttps(req) ? 'https' : publicProtocol || 'http');
      return res.redirect(
        302,
        `${effectiveProto}://${session.slug}.${wildcardDomain}/?sb_launch=${encodeURIComponent(launchToken)}`
      );
    }
    return res.redirect(302, `/r/${session.slug || session.code}/`);
  });

  // 6. Protected Path-based Router Proxy (`/r/<token-or-code>/*`)
  app.all(['/r/:code', '/r/:code/*'], requireStaffPage, rawBodyParser, (req, res) => {
    const rawIdentifier = String(req.params.code || '').trim();
    const session = store.getByCodeOrSlug(rawIdentifier);
    if (!session) {
      if (!/^(?:\d{6}|rx-[a-f0-9]+)$/i.test(rawIdentifier)) {
        const fallback = resolveFallbackSession(req, req.staffUser);
        if (fallback) {
          const fbPrefix = `/r/${fallback.routeId}`;
          const suffixPart = req.params[0] ? `/${req.params[0]}` : '';
          const queryIdx = req.originalUrl.indexOf('?');
          const query = queryIdx >= 0 ? req.originalUrl.slice(queryIdx) : '';
          let recoveredPath = `/${rawIdentifier}${suffixPart}`;
          recoveredPath = stripDuplicateProxyPrefix(recoveredPath, fbPrefix);
          recoveredPath = stripDuplicateProxyPrefix(recoveredPath, `/r/${fallback.session.code}`);
          return forwardHttpToPhone({
            store,
            session: fallback.session,
            req,
            res,
            targetPath: `${recoveredPath}${query}`,
            prefix: fbPrefix,
            routeId: fallback.routeId,
          });
        }
      }
      return res.status(404).send('Invalid or expired session code.');
    }
    if (!canAccessSession(req.staffUser, session)) {
      return res.status(403).send('Access denied: session belongs to another company/user.');
    }

    const routeId =
      rawIdentifier.toLowerCase() === String(session.slug || '').toLowerCase()
        ? session.slug
        : session.code;
    const prefix = `/r/${routeId}`;
    if (req.path === prefix || req.path === `/r/${rawIdentifier}`) {
      if (req.path === prefix) {
        return res.redirect(302, `${prefix}/`);
      }
    }

    let suffix = req.params[0] ? `/${req.params[0]}` : '/';
    suffix = stripDuplicateProxyPrefix(suffix, prefix);
    suffix = stripDuplicateProxyPrefix(suffix, `/r/${session.code}`);
    const queryIdx = req.originalUrl.indexOf('?');
    const query = queryIdx >= 0 ? req.originalUrl.slice(queryIdx) : '';

    return forwardHttpToPhone({
      store,
      session,
      req,
      res,
      targetPath: `${suffix}${query}`,
      prefix,
      routeId,
    });
  });

  function resolveFallbackSession(req, user) {
    if (!user) return null;
    const referer = req.headers.referer || '';
    if (referer.includes('/panel')) return null;
    const refMatch = referer.match(/\/r\/(\d{6}|rx-[a-f0-9]+)/i);
    const cookieCode = parseCookieValue(req.headers.cookie, 'sb_active_code');
    const identifier = (refMatch && refMatch[1]) || cookieCode;
    if (!identifier) return null;
    const session = store.getByCodeOrSlug(identifier);
    if (!session || session.status !== 'connected' || !canAccessSession(user, session)) {
      return null;
    }
    const routeId =
      String(identifier).toLowerCase() === String(session.slug || '').toLowerCase()
        ? session.slug
        : session.code;
    return { session, routeId };
  }

  // 7. Serve ISP Technician Dashboard UI & Privacy Policy
  const publicDir = path.join(__dirname, '..', 'public');
  const setNoStorePanelHeaders = (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
  };
  app.get(['/privacy', '/privacy.html'], (_req, res) => {
    res.sendFile(path.join(publicDir, 'privacy.html'));
  });
  app.get(['/panel/login', '/panel/login.html'], (_req, res) => {
    setNoStorePanelHeaders(res);
    res.sendFile(path.join(publicDir, 'login.html'));
  });
  app.get('/', requireStaffPage, (req, res, next) => {
    if (resolveFallbackSession(req, req.staffUser)) {
      return next();
    }
    setNoStorePanelHeaders(res);
    return res.sendFile(path.join(publicDir, 'index.html'));
  });
  app.get(['/panel', '/panel/', '/panel/index.html', '/panel/remote'], requireStaffPage, (_req, res) => {
    setNoStorePanelHeaders(res);
    res.sendFile(path.join(publicDir, 'index.html'));
  });
  app.use(
    '/panel',
    express.static(publicDir, {
      index: false,
      etag: false,
      setHeaders: (res) => setNoStorePanelHeaders(res),
    })
  );

  // Short-circuit Cloudflare Web Analytics / RUM beacons so they are never forwarded to customer LAN routers
  app.all('/cdn-cgi/*', (_req, res) => res.status(204).end());

  // 8. Protected Fallback Catcher
  app.use(rawBodyParser, (req, res, next) => {
    const user = getStaffUser(req);
    const resolved = resolveFallbackSession(req, user);
    if (!resolved) return next();
    const { session, routeId } = resolved;
    const prefix = `/r/${routeId}`;

    const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
    if (
      req.method === 'GET' &&
      dest === 'document' &&
      !req.originalUrl.startsWith(prefix) &&
      !req.originalUrl.startsWith(`/r/${session.code}`)
    ) {
      return res.redirect(302, `${prefix}${req.originalUrl}`);
    }

    return forwardHttpToPhone({
      store,
      session,
      req,
      res,
      targetPath: req.originalUrl || '/',
      prefix,
      routeId,
    });
  });

  // 9. Hardened JSON Error Handler (suppress stack traces & internal file paths)
  app.use((err, _req, res, _next) => {
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Payload too large' });
    }
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
      return res.status(400).json({ error: 'Malformed JSON body' });
    }
    return res.status(500).json({ error: 'Internal server error' });
  });

  const server = http.createServer(app);
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 10000;
  server.maxHeadersCount = 64;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 15 * 1024 * 1024,
    perMessageDeflate: false,
  });
  let activePanelSockets = 0;

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/ws/panel') {
      const authInfo = getStaffAuth(req);
      if (!authInfo) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      if (activePanelSockets >= 200) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws._staffAuth = authInfo;
        ws._staffUser = authInfo.user;
        activePanelSockets++;
        ws.once('close', () => {
          activePanelSockets = Math.max(0, activePanelSockets - 1);
        });
        ws.on('message', (msg) => {
          if (Buffer.byteLength(msg) > 4096) {
            ws.close(1009, 'Unexpected panel message');
          }
        });
        wss.emit('connection', ws, req, url);
      });
      return;
    }

    if (url.pathname === '/ws/phone') {
      const ip = getClientIp(req);
      if (!checkCodeRateLimit(ip)) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws._clientIp = ip;
        wss.emit('connection', ws, req, url);
      });
      return;
    }

    socket.destroy();
  });

  wss.on('connection', (ws, _req, url) => {
    if (url.pathname === '/ws/panel') {
      handlePanelWebSocket(ws, store, auth, tickets, reports, ws._staffAuth || { user: ws._staffUser }, {
        ispName,
        wildcardDomain,
        publicProtocol,
      });
      return;
    }

    if (url.pathname === '/ws/phone') {
      handlePhoneWebSocket(ws, url, store, () => recordCodeFailure(ws._clientIp));
    }
  });

  return { app, server, wss, store, auth, tickets, reports };
}

function buildRouterUrl(req, session, { wildcardDomain, publicProtocol }) {
  if (wildcardDomain) {
    const effectiveProto =
      process.env.PUBLIC_PROTOCOL || (isRequestHttps(req) ? 'https' : publicProtocol || 'http');
    return `${effectiveProto}://${session.slug}.${wildcardDomain}/`;
  }
  const host = (req && req.get && req.get('host')) || `localhost:${process.env.PORT || 3000}`;
  const proto = isRequestHttps(req) ? 'https' : (req && req.protocol) || 'http';
  return `${proto}://${host}/r/${session.slug || session.code}/`;
}

function handlePanelWebSocket(ws, store, auth, tickets, reports, staffAuth, config) {
  const staffUser = (staffAuth && staffAuth.user) || staffAuth;
  const sessionSid = staffAuth && staffAuth.sid;
  const initialExp = (staffAuth && staffAuth.exp) || 0;

  const isWsSessionAlive = () => {
    if (!initialExp) return true;
    const deadline = auth.getSessionExpiry(sessionSid, initialExp);
    return Date.now() <= deadline;
  };

  const sendSnapshot = () => {
    if (ws.readyState !== 1) return;
    if (!isWsSessionAlive()) {
      try {
        ws.send(JSON.stringify({ type: 'session_expired' }));
      } catch {}
      ws.close(4001, 'Session timed out');
      return;
    }
    const freshUser = auth.getPublicUser(staffUser.username);
    if (!freshUser || !freshUser.active) {
      ws.close(1008, 'Account disabled');
      return;
    }

    const visibleSessions = store
      .listPublicSessions()
      .filter((s) => canAccessSession(freshUser, s));
    const visibleTickets = tickets
      .listPublicTickets()
      .filter((t) => canAccessTicket(freshUser, t));
    const visibleReports = reports
      .listPublicReports()
      .filter((r) => canAccessTicket(freshUser, r));

    const currentDeadline = initialExp ? auth.getSessionExpiry(sessionSid, initialExp) : 0;
    const currentTimeoutMin = Math.max(
      1,
      Math.round(
        ((staffAuth && staffAuth.ttlMs) ||
          (freshUser.sessionTimeoutMinutes || 60) * 60 * 1000) / 60000
      )
    );

    ws.send(
      JSON.stringify({
        type: 'snapshot',
        ispName: freshUser.effectiveCompanyName || config.ispName,
        wildcardDomain: config.wildcardDomain || null,
        lanIps: getLanIpAddresses(),
        user: freshUser,
        sessionExpiresAt: currentDeadline || null,
        sessionTimeoutMinutes: currentTimeoutMin,
        sessions: visibleSessions,
        tickets: visibleTickets,
        reports: visibleReports,
      })
    );
  };

  sendSnapshot();
  const expiryTimer = setInterval(() => {
    if (ws.readyState === 1 && !isWsSessionAlive()) {
      try {
        ws.send(JSON.stringify({ type: 'session_expired' }));
      } catch {}
      ws.close(4001, 'Session timed out');
    }
  }, 5000);
  if (expiryTimer.unref) expiryTimer.unref();

  const unsubStore = store.subscribe(() => sendSnapshot());
  const unsubAuth = auth.subscribe(() => sendSnapshot());
  const unsubTickets = tickets.subscribe(() => sendSnapshot());
  const unsubReports = reports.subscribe(() => sendSnapshot());
  const cleanup = () => {
    clearInterval(expiryTimer);
    unsubStore();
    unsubAuth();
    unsubTickets();
    unsubReports();
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);
}

function handlePhoneWebSocket(ws, url, store, onFailure) {
  const code = String(url.searchParams.get('code') || '').trim();
  if (!/^\d{6}$/.test(code)) {
    if (onFailure) onFailure();
    ws.close(1008, 'Invalid code format');
    return;
  }

  const result = store.attachPhone(code, ws, {
    deviceModel: url.searchParams.get('device') || 'Android Phone',
    wifiName: url.searchParams.get('wifi') || 'Home Wi-Fi',
    routerIp: url.searchParams.get('routerIp') || '192.168.0.1',
    routerPort: url.searchParams.get('routerPort'),
    routerScheme: url.searchParams.get('routerScheme'),
    internetPath: url.searchParams.get('path') || 'Wi-Fi',
    signalDbm: url.searchParams.get('rssi'),
    signalQuality: url.searchParams.get('quality'),
    bandLabel: url.searchParams.get('band'),
    linkSpeedMbps: url.searchParams.get('linkSpeed'),
    packetLossPct: url.searchParams.get('loss'),
    secondaryRouters: url.searchParams.get('secondaryRouters'),
  });

  if (!result.ok) {
    if (onFailure) onFailure();
    ws.close(1008, result.reason);
    return;
  }
  const session = result.session;

  ws.send(
    JSON.stringify({
      type: 'welcome',
      code: session.code,
      expiresAt: session.expiresAt,
    })
  );

  ws.on('message', (raw) => {
    const rawStr = raw.toString();
    let msg;
    try {
      msg = JSON.parse(rawStr);
    } catch {
      return;
    }

    if (msg.type === 'http_response' && msg.reqId) {
      const pending = session.pendingRequests.get(msg.reqId);
      if (pending) {
        clearTimeout(pending.timer);
        session.pendingRequests.delete(msg.reqId);
        pending.resolve(msg);
      }
    } else if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
    } else if (msg.type === 'meta_update') {
      store.updatePhoneMeta(session.code, msg.meta || {});
    } else if (msg.type === 'router_photo') {
      try {
        store.addRouterPhoto(session.code, msg);
      } catch {
        // Ignore oversized or invalid photo payloads
      }
    } else if (msg.type === 'stop_by_customer') {
      store.endSession(session.code, 'Stopped by customer on mobile app');
    }
  });

  ws.on('close', () => {
    if (session.ws === ws) {
      session.ws = null;
      if (session.status !== 'ended') {
        store.endSession(session.code, 'Phone disconnected');
      }
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const { server } = createAppServer();
  server.listen(port, '0.0.0.0', () => {
    const ips = getLanIpAddresses();
    console.log(`\n==================================================`);
    console.log(` Sundaram Broadband — Multi-Tenant Relay Server`);
    console.log(`==================================================`);
    console.log(` Panel (Local):  http://localhost:${port}/panel/remote`);
    for (const ip of ips) {
      console.log(` Panel (LAN):    http://${ip}:${port}/panel/remote`);
    }
    console.log(`==================================================\n`);
  });
}

module.exports = { createAppServer, getLanIpAddresses };
