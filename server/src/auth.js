const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SESSION_COOKIE_NAME = 'sb_staff_session';
const DEFAULT_SESSION_TIMEOUT_MINUTES = 60;
const MIN_SESSION_TIMEOUT_MINUTES = 1;
const MAX_SESSION_TIMEOUT_MINUTES = 1440;
const DEFAULT_SESSION_TTL_MS = DEFAULT_SESSION_TIMEOUT_MINUTES * 60 * 1000;
const MAX_LOGO_BYTES = 450 * 1024;
const VALID_LOGO_DATA_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i;

const DEFAULT_BRANDING = {
  companyName: 'Sundaram Broadband',
  logoDataUrl: '',
  supportPhone: '+919932978787',
  supportWhatsapp: '919932978787',
  selfcareUrl: 'https://selfcare.sundarambroadband.co.in',
  plansUrl: 'https://sundarambroadband.co.in/plans.html',
  tvOttUrl: 'https://sundarambroadband.co.in/tv.html',
  speedtestUrl: 'https://sundaram.speedtestcustom.com/',
  noticeBanner: '',
};

function sanitizeHttpsUrl(raw, fallback = '') {
  if (raw === undefined) return fallback;
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.length > 256) throw new Error('URL too long (max 256 characters)');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('URL must begin with https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL credentials are not allowed');
  }
  return parsed.toString();
}

function sanitizePhoneValue(raw, { allowPlus = false, maxLen = 24 } = {}) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const cleaned = allowPlus ? str.replace(/[^0-9+]/g, '') : str.replace(/[^0-9]/g, '');
  return cleaned.slice(0, maxLen);
}

function sanitizeNoticeText(raw) {
  return String(raw || '')
    .replace(/[\x00-\x1F\x7F<>]/g, ' ')
    .trim()
    .slice(0, 240);
}

function sanitizeSessionTimeoutMinutes(raw, fallback = DEFAULT_SESSION_TIMEOUT_MINUTES, { throwOnInvalid = false } = {}) {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n < MIN_SESSION_TIMEOUT_MINUTES || n > MAX_SESSION_TIMEOUT_MINUTES) {
    if (throwOnInvalid) {
      throw new Error(`Session timeout must be between ${MIN_SESSION_TIMEOUT_MINUTES} and ${MAX_SESSION_TIMEOUT_MINUTES} minutes`);
    }
    return fallback;
  }
  return n;
}

class InsufficientCreditsError extends Error {
  constructor(message = 'Insufficient tokens! Contact your Admin or Super Admin to add tokens.') {
    super(message);
    this.name = 'InsufficientCreditsError';
    this.statusCode = 402;
  }
}

function hashPassword(password, saltHex = crypto.randomBytes(16).toString('hex')) {
  const pwStr = String(password || '');
  if (pwStr.length > 128) {
    throw new Error('Password must be 128 characters or fewer');
  }
  const derived = crypto.scryptSync(pwStr, saltHex, 64).toString('hex');
  return `${saltHex}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const pwStr = String(password || '');
  if (!pwStr || pwStr.length > 128) return false;
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [saltHex, expectedHex] = parts;
  const actualBuf = crypto.scryptSync(pwStr, saltHex, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function computePasswordVersion(passwordHash) {
  return crypto.createHash('sha256').update(String(passwordHash || '')).digest('hex').slice(0, 12);
}

function sanitizeLogoDataUrl(rawLogo) {
  if (rawLogo === null || rawLogo === '') return '';
  const trimmed = String(rawLogo).trim();
  if (!trimmed) return '';
  if (!VALID_LOGO_DATA_RE.test(trimmed)) {
    throw new Error('Logo must be a valid PNG, JPG, or WebP image');
  }
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_LOGO_BYTES) {
    throw new Error('Logo image is too large (max ~300 KB)');
  }
  return trimmed;
}

function normalizeRole(role) {
  if (role === 'super_admin') return 'super_admin';
  if (role === 'admin') return 'admin';
  if (role === 'staff' || role === 'tech' || role === 'partner') return 'staff';
  return 'staff';
}

/**
 * Manages 3-tier accounts (super_admin -> admin -> staff),
 * white-label company name + logo branding, and token balances/transfers.
 */
class AuthManager {
  constructor(options = {}) {
    this.dataDir = options.dataDir || path.join(__dirname, '..', 'data');
    this.usersFile = path.join(this.dataDir, 'users.json');
    this.ledgerFile = path.join(this.dataDir, 'credit_ledger.json');
    this.secretFile = path.join(this.dataDir, '.session_secret');
    this.customSessionTtlMs = options.sessionTtlMs ? Math.max(100, Number(options.sessionTtlMs)) : null;
    this.sessionTtlMs = this.customSessionTtlMs || DEFAULT_SESSION_TTL_MS;
    this.defaultCompanyName = options.defaultCompanyName || 'Sundaram Broadband';
    this.failedAttempts = new Map();
    this.sessionDeadlines = new Map();
    this.revokedSids = new Set();
    this.listeners = new Set();

    fs.mkdirSync(this.dataDir, { recursive: true });
    this.secret = this.loadOrCreateSecret(options.sessionSecret || process.env.SESSION_SECRET);
    this.users = this.loadOrInitUsers(
      options.defaultAdminUser || process.env.ADMIN_USER || 'admin',
      options.defaultAdminPass || process.env.ADMIN_PASS || 'sundaram@2026'
    );
    this.ledger = this.loadLedger();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emitChange() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  loadOrCreateSecret(envSecret) {
    if (envSecret && envSecret.length >= 16) return envSecret;
    if (fs.existsSync(this.secretFile)) {
      const existing = fs.readFileSync(this.secretFile, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(this.secretFile, generated, 'utf8');
    return generated;
  }

  loadOrInitUsers(defaultUser, defaultPass) {
    if (fs.existsSync(this.usersFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.usersFile, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) {
          const hasSuperAdmin = parsed.some((u) => u.role === 'super_admin');
          let migrated = false;

          const normalized = parsed.map((u) => {
            let role = normalizeRole(u.role);
            // Upgrade legacy single root admin to super_admin on first migration
            if (!hasSuperAdmin && u.role === 'admin' && u.username === String(defaultUser).trim().toLowerCase()) {
              role = 'super_admin';
              migrated = true;
            }
            return {
              ...u,
              role,
              displayName: u.displayName || u.username,
              companyName: u.companyName || (role === 'super_admin' ? this.defaultCompanyName : ''),
              logoDataUrl: u.logoDataUrl || '',
              supportPhone: u.supportPhone !== undefined ? u.supportPhone : (role === 'super_admin' ? DEFAULT_BRANDING.supportPhone : ''),
              supportWhatsapp: u.supportWhatsapp !== undefined ? u.supportWhatsapp : (role === 'super_admin' ? DEFAULT_BRANDING.supportWhatsapp : ''),
              selfcareUrl: u.selfcareUrl !== undefined ? u.selfcareUrl : (role === 'super_admin' ? DEFAULT_BRANDING.selfcareUrl : ''),
              plansUrl: u.plansUrl !== undefined ? u.plansUrl : (role === 'super_admin' ? DEFAULT_BRANDING.plansUrl : ''),
              tvOttUrl: u.tvOttUrl !== undefined ? u.tvOttUrl : (role === 'super_admin' ? DEFAULT_BRANDING.tvOttUrl : ''),
              speedtestUrl: u.speedtestUrl !== undefined ? u.speedtestUrl : (role === 'super_admin' ? DEFAULT_BRANDING.speedtestUrl : ''),
              noticeBanner: u.noticeBanner || '',
              parentAdmin: u.parentAdmin || '',
              role,
              sessionTimeoutMinutes: sanitizeSessionTimeoutMinutes(
                u.sessionTimeoutMinutes,
                DEFAULT_SESSION_TIMEOUT_MINUTES
              ),
              credits: role === 'super_admin' ? null : Math.max(0, Math.floor(Number(u.credits) || 0)),
              active: u.active !== false,
            };
          });

          if (migrated) {
            this.saveUsers(normalized);
          }
          return normalized;
        }
      } catch {
        // Reinitialize if corrupt
      }
    }

    const initial = [
      {
        username: String(defaultUser).trim().toLowerCase(),
        displayName: 'Super Admin',
        companyName: this.defaultCompanyName,
        logoDataUrl: '',
        supportPhone: DEFAULT_BRANDING.supportPhone,
        supportWhatsapp: DEFAULT_BRANDING.supportWhatsapp,
        selfcareUrl: DEFAULT_BRANDING.selfcareUrl,
        plansUrl: DEFAULT_BRANDING.plansUrl,
        tvOttUrl: DEFAULT_BRANDING.tvOttUrl,
        speedtestUrl: DEFAULT_BRANDING.speedtestUrl,
        noticeBanner: '',
        parentAdmin: '',
        role: 'super_admin',
        sessionTimeoutMinutes: DEFAULT_SESSION_TIMEOUT_MINUTES,
        credits: null,
        active: true,
        passwordHash: hashPassword(defaultPass),
        createdAt: Date.now(),
      },
    ];
    this.saveUsers(initial);
    return initial;
  }

  loadLedger() {
    if (fs.existsSync(this.ledgerFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.ledgerFile, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // Ignore corrupt ledger
      }
    }
    return [];
  }

  saveUsers(list = this.users) {
    fs.writeFileSync(this.usersFile, JSON.stringify(list, null, 2), 'utf8');
  }

  saveLedger() {
    fs.writeFileSync(this.ledgerFile, JSON.stringify(this.ledger, null, 2), 'utf8');
  }

  recordLedger({ username, delta, balanceAfter, reason, by }) {
    const entry = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      username,
      delta,
      balanceAfter,
      reason: String(reason || ''),
      by: String(by || 'system'),
    };
    this.ledger.unshift(entry);
    if (this.ledger.length > 500) {
      this.ledger.length = 500;
    }
    this.saveLedger();
    return entry;
  }

  checkRateLimit(ip) {
    const key = String(ip || 'unknown').slice(0, 64);
    const now = Date.now();
    const record = this.failedAttempts.get(key);
    if (!record) return true;
    if (now - record.windowStart > 10 * 60 * 1000) {
      this.failedAttempts.delete(key);
      return true;
    }
    return record.count < 10;
  }

  recordFailure(ip) {
    const key = String(ip || 'unknown').slice(0, 64);
    const now = Date.now();
    if (this.failedAttempts.size >= 10000) {
      for (const [k, rec] of this.failedAttempts) {
        if (now - rec.windowStart > 10 * 60 * 1000) {
          this.failedAttempts.delete(k);
        }
      }
      if (this.failedAttempts.size >= 10000) {
        const oldestKey = this.failedAttempts.keys().next().value;
        if (oldestKey !== undefined) this.failedAttempts.delete(oldestKey);
      }
    }
    const record = this.failedAttempts.get(key);
    if (!record || now - record.windowStart > 10 * 60 * 1000) {
      this.failedAttempts.set(key, { count: 1, windowStart: now });
    } else {
      record.count += 1;
    }
  }

  clearFailures(ip) {
    this.failedAttempts.delete(String(ip || 'unknown'));
  }

  getPublicPlatformBranding() {
    const superUser = this.users.find((u) => u.role === 'super_admin' && u.active !== false) || this.users[0];
    return this.resolveEffectiveBranding(superUser ? superUser.username : '');
  }

  resolveEffectiveBranding(username) {
    const clean = String(username || '').trim().toLowerCase();
    const user = this.users.find((u) => u.username === clean);
    const superUser = this.users.find((u) => u.role === 'super_admin' && u.active !== false) || null;
    if (!user) {
      return {
        companyName: (superUser && superUser.companyName) || this.defaultCompanyName,
        logoDataUrl: (superUser && superUser.logoDataUrl) || '',
        supportPhone: (superUser && superUser.supportPhone) || DEFAULT_BRANDING.supportPhone,
        supportWhatsapp: (superUser && superUser.supportWhatsapp) || DEFAULT_BRANDING.supportWhatsapp,
        selfcareUrl: (superUser && superUser.selfcareUrl) || DEFAULT_BRANDING.selfcareUrl,
        plansUrl: (superUser && superUser.plansUrl) || DEFAULT_BRANDING.plansUrl,
        tvOttUrl: (superUser && superUser.tvOttUrl) || DEFAULT_BRANDING.tvOttUrl,
        speedtestUrl: (superUser && superUser.speedtestUrl) || DEFAULT_BRANDING.speedtestUrl,
        noticeBanner: (superUser && superUser.noticeBanner) || '',
      };
    }
    const parent = user.parentAdmin
      ? this.users.find((u) => u.username === user.parentAdmin)
      : null;

    const companyName =
      (user.companyName && user.companyName.trim()) ||
      (parent && parent.companyName && parent.companyName.trim()) ||
      (user.role === 'admin' && user.displayName && user.displayName !== user.username ? user.displayName : '') ||
      (superUser && superUser.companyName && superUser.companyName.trim()) ||
      this.defaultCompanyName;

    const logoDataUrl =
      (user.logoDataUrl && user.logoDataUrl.trim()) ||
      (parent && parent.logoDataUrl && parent.logoDataUrl.trim()) ||
      '';

    const pickField = (key, fallback = '') =>
      (user[key] && String(user[key]).trim()) ||
      (parent && parent[key] && String(parent[key]).trim()) ||
      (superUser && superUser[key] && String(superUser[key]).trim()) ||
      fallback;

    return {
      companyName,
      logoDataUrl,
      supportPhone: pickField('supportPhone', DEFAULT_BRANDING.supportPhone),
      supportWhatsapp: pickField('supportWhatsapp', DEFAULT_BRANDING.supportWhatsapp),
      selfcareUrl: pickField('selfcareUrl', DEFAULT_BRANDING.selfcareUrl),
      plansUrl: pickField('plansUrl', DEFAULT_BRANDING.plansUrl),
      tvOttUrl: pickField('tvOttUrl', DEFAULT_BRANDING.tvOttUrl),
      speedtestUrl: pickField('speedtestUrl', DEFAULT_BRANDING.speedtestUrl),
      noticeBanner: pickField('noticeBanner', ''),
    };
  }

  toPublicUser(u) {
    if (!u) return null;
    const effective = this.resolveEffectiveBranding(u.username);
    return {
      username: u.username,
      displayName: u.displayName || u.username,
      companyName: u.companyName || '',
      effectiveCompanyName: effective.companyName,
      logoDataUrl: u.logoDataUrl || '',
      effectiveLogoDataUrl: effective.logoDataUrl,
      supportPhone: u.supportPhone || '',
      supportWhatsapp: u.supportWhatsapp || '',
      selfcareUrl: u.selfcareUrl || '',
      plansUrl: u.plansUrl || '',
      tvOttUrl: u.tvOttUrl || '',
      speedtestUrl: u.speedtestUrl || '',
      noticeBanner: u.noticeBanner || '',
      effectiveBranding: effective,
      parentAdmin: u.parentAdmin || '',
      role: u.role,
      sessionTimeoutMinutes: sanitizeSessionTimeoutMinutes(
        u.sessionTimeoutMinutes,
        DEFAULT_SESSION_TIMEOUT_MINUTES
      ),
      credits: u.role === 'super_admin' ? null : Math.max(0, Math.floor(Number(u.credits) || 0)),
      active: u.active !== false,
      createdAt: u.createdAt,
    };
  }

  getPublicUser(username) {
    const clean = String(username || '').trim().toLowerCase();
    return this.toPublicUser(this.users.find((u) => u.username === clean));
  }

  authenticateDetailed(username, password) {
    if (typeof username !== 'string' || typeof password !== 'string') {
      return { ok: false, error: 'Invalid username or password' };
    }
    const cleanUser = username.trim().toLowerCase();
    const user = this.users.find((u) => u.username === cleanUser);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return { ok: false, error: 'Invalid username or password' };
    }
    if (user.active === false) {
      return { ok: false, error: 'Account suspended. Contact your administrator.' };
    }
    return { ok: true, user: this.toPublicUser(user) };
  }

  resolveAdminUsername(rawAdmin) {
    if (typeof rawAdmin !== 'string' || !rawAdmin.trim()) return '';
    const clean = rawAdmin.trim().toLowerCase();
    const admin = this.users.find((u) => u.role === 'admin' && u.active !== false && u.username === clean);
    return admin ? admin.username : '';
  }

  getEffectiveSessionTtlMs(user, overrideMinutes = null) {
    if (overrideMinutes !== undefined && overrideMinutes !== null && overrideMinutes !== '') {
      const mins = sanitizeSessionTimeoutMinutes(overrideMinutes, DEFAULT_SESSION_TIMEOUT_MINUTES, {
        throwOnInvalid: true,
      });
      return mins * 60 * 1000;
    }
    if (this.customSessionTtlMs) {
      return this.customSessionTtlMs;
    }
    const mins = sanitizeSessionTimeoutMinutes(
      user && user.sessionTimeoutMinutes,
      DEFAULT_SESSION_TIMEOUT_MINUTES
    );
    return mins * 60 * 1000;
  }

  issueSessionWithMeta(user, overrideTtlMs = null, { sid = null, customLoginTimeout = false } = {}) {
    const fullUser = this.users.find((u) => u.username === user.username) || user;
    const ttlMs =
      overrideTtlMs !== undefined && overrideTtlMs !== null && Number(overrideTtlMs) > 0
        ? Number(overrideTtlMs)
        : this.getEffectiveSessionTtlMs(fullUser);
    const exp = Date.now() + ttlMs;
    const sessionSid = sid || crypto.randomBytes(8).toString('hex');
    if (this.sessionDeadlines.size > 5000) {
      const now = Date.now();
      for (const [k, v] of this.sessionDeadlines) {
        if (now > v) this.sessionDeadlines.delete(k);
      }
      if (this.sessionDeadlines.size > 5000) this.sessionDeadlines.clear();
    }
    this.sessionDeadlines.set(sessionSid, exp);
    this.revokedSids.delete(sessionSid);
    const payload = {
      username: user.username,
      role: user.role,
      pv: computePasswordVersion(fullUser ? fullUser.passwordHash : ''),
      sid: sessionSid,
      ttlMs,
      exp,
      custom: Boolean(customLoginTimeout),
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', this.secret).update(encoded).digest('base64url');
    return {
      token: `${encoded}.${sig}`,
      sid: sessionSid,
      exp,
      ttlMs,
      custom: Boolean(customLoginTimeout),
      sessionTimeoutMinutes: Math.max(1, Math.round(ttlMs / 60000)),
    };
  }

  issueSessionToken(user, overrideTtlMs = null) {
    return this.issueSessionWithMeta(user, overrideTtlMs).token;
  }

  revokeSession(sid) {
    if (!sid) return;
    if (this.revokedSids.size > 5000) {
      this.revokedSids.clear();
    }
    this.revokedSids.add(String(sid));
    this.sessionDeadlines.delete(String(sid));
  }

  getSessionExpiry(sid, fallbackExp = 0) {
    if (!sid) return fallbackExp;
    const cleanSid = String(sid);
    if (this.revokedSids.has(cleanSid)) return 0;
    return this.sessionDeadlines.get(cleanSid) || fallbackExp;
  }

  verifySessionTokenDetailed(token) {
    if (!token || typeof token !== 'string' || token.length > 2048) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', this.secret).update(encoded).digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }

    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!payload || !payload.username || !payload.exp || Date.now() > payload.exp) {
        return null;
      }
      if (payload.sid && this.revokedSids.has(String(payload.sid))) {
        return null;
      }
      const user = this.users.find((u) => u.username === payload.username);
      if (!user || user.active === false) return null;
      if (payload.pv && payload.pv !== computePasswordVersion(user.passwordHash)) {
        return null;
      }
      const ttlMs =
        Number(payload.ttlMs) > 0 ? Number(payload.ttlMs) : this.getEffectiveSessionTtlMs(user);
      return {
        user: this.toPublicUser(user),
        sid: payload.sid || null,
        exp: Number(payload.exp),
        ttlMs,
        custom: Boolean(payload.custom),
        sessionTimeoutMinutes: Math.max(1, Math.round(ttlMs / 60000)),
      };
    } catch {
      return null;
    }
  }

  verifySessionToken(token) {
    const info = this.verifySessionTokenDetailed(token);
    return info ? info.user : null;
  }

  getAuthInfoFromCookieHeader(cookieHeader) {
    if (!cookieHeader) return null;
    const parts = String(cookieHeader).split(';');
    for (const part of parts) {
      const [k, ...rest] = part.trim().split('=');
      if (k === SESSION_COOKIE_NAME) {
        return this.verifySessionTokenDetailed(decodeURIComponent(rest.join('=')));
      }
    }
    return null;
  }

  getUserFromCookieHeader(cookieHeader) {
    const info = this.getAuthInfoFromCookieHeader(cookieHeader);
    return info ? info.user : null;
  }

  shouldAttachWildcardDomain(wildcardDomain, requestHost = '') {
    if (!wildcardDomain) return false;
    const cleanWild = String(wildcardDomain).split(':')[0].trim().toLowerCase();
    if (!cleanWild) return false;
    if (!requestHost) return true;
    const cleanReqHost = String(requestHost).split(':')[0].trim().toLowerCase();
    return cleanReqHost === cleanWild || cleanReqHost.endsWith(`.${cleanWild}`);
  }

  buildSessionCookie(
    token,
    { isHttps = false, wildcardDomain = '', requestHost = '', maxAgeMs = null } = {}
  ) {
    const effectiveMs =
      maxAgeMs !== undefined && maxAgeMs !== null && Number(maxAgeMs) > 0
        ? Number(maxAgeMs)
        : this.sessionTtlMs;
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${Math.max(1, Math.ceil(effectiveMs / 1000))}`,
    ];
    if (isHttps) parts.push('Secure');
    if (this.shouldAttachWildcardDomain(wildcardDomain, requestHost)) {
      parts.push(`Domain=.${String(wildcardDomain).split(':')[0].trim().toLowerCase()}`);
    }
    return parts.join('; ');
  }

  buildClearCookie({ isHttps = false, wildcardDomain = '', requestHost = '' } = {}) {
    const parts = [
      `${SESSION_COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (isHttps) parts.push('Secure');
    if (this.shouldAttachWildcardDomain(wildcardDomain, requestHost)) {
      parts.push(`Domain=.${String(wildcardDomain).split(':')[0].trim().toLowerCase()}`);
    }
    return parts.join('; ');
  }

  issueWildcardLaunchToken(authInfo, targetSubId) {
    if (!authInfo || !authInfo.user || !targetSubId) {
      throw new Error('Cannot issue launch token without session context');
    }
    const fullUser = this.users.find((u) => u.username === authInfo.user.username);
    if (!fullUser || fullUser.active === false) {
      throw new Error('User inactive');
    }
    const payload = {
      type: 'wc_launch',
      username: fullUser.username,
      pv: computePasswordVersion(fullUser.passwordHash),
      sid: authInfo.sid || null,
      ttlMs: authInfo.ttlMs || this.getEffectiveSessionTtlMs(fullUser),
      custom: Boolean(authInfo.custom),
      sub: String(targetSubId).trim().toLowerCase(),
      exp: Date.now() + 60 * 1000,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', this.secret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifyWildcardLaunchToken(token, expectedSubId) {
    if (!token || typeof token !== 'string' || token.length > 2048 || !expectedSubId) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', this.secret).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!payload || payload.type !== 'wc_launch' || !payload.username || !payload.exp) {
        return null;
      }
      if (Date.now() > payload.exp) return null;
      if (payload.sub !== String(expectedSubId).trim().toLowerCase()) return null;
      if (payload.sid && this.revokedSids.has(String(payload.sid))) return null;
      const user = this.users.find((u) => u.username === payload.username);
      if (!user || user.active === false) return null;
      if (payload.pv !== computePasswordVersion(user.passwordHash)) return null;
      const ttlMs = Number(payload.ttlMs) > 0 ? Number(payload.ttlMs) : this.getEffectiveSessionTtlMs(user);
      return {
        user: this.toPublicUser(user),
        sid: payload.sid || null,
        ttlMs,
        custom: Boolean(payload.custom),
      };
    } catch {
      return null;
    }
  }

  listVisibleUsers(actingUser) {
    if (actingUser.role === 'super_admin') {
      return this.users.map((u) => this.toPublicUser(u));
    }
    if (actingUser.role === 'admin') {
      return this.users
        .filter((u) => u.role === 'staff' && u.parentAdmin === actingUser.username)
        .map((u) => this.toPublicUser(u));
    }
    return [];
  }

  createUser(
    {
      username,
      password,
      role = 'staff',
      displayName = '',
      companyName = '',
      logoDataUrl = '',
      credits = 0,
      parentAdmin = '',
      sessionTimeoutMinutes,
    },
    actingUser
  ) {
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,32}$/.test(cleanUser)) {
      throw new Error('Username must be 3-32 characters (letters, numbers, _, ., -)');
    }
    if (!password || String(password).length < 6) {
      throw new Error('Password must be at least 6 characters');
    }
    if (this.users.some((u) => u.username === cleanUser)) {
      throw new Error('Username already exists');
    }

    let targetRole;
    let ownerAdmin = '';
    if (actingUser.role === 'super_admin') {
      targetRole = normalizeRole(role);
      if (targetRole === 'staff' && parentAdmin) {
        const cleanParent = String(parentAdmin).trim().toLowerCase();
        const pUser = this.users.find((u) => u.username === cleanParent && u.role === 'admin');
        if (!pUser) throw new Error('Assigned parent admin not found');
        ownerAdmin = pUser.username;
      }
    } else if (actingUser.role === 'admin') {
      // Admin can ONLY create their own staff accounts
      targetRole = 'staff';
      ownerAdmin = actingUser.username;
    } else {
      throw new Error('Permission denied');
    }

    const initialCredits =
      targetRole === 'super_admin' ? null : Math.max(0, Math.floor(Number(credits) || 0));

    // If an admin assigns initial tokens to new staff, transfer from admin's own token balance
    let adminObj = null;
    if (actingUser.role === 'admin' && initialCredits > 0) {
      adminObj = this.users.find((u) => u.username === actingUser.username);
      const adminBal = Math.max(0, Math.floor(Number(adminObj?.credits) || 0));
      if (adminBal < initialCredits) {
        throw new InsufficientCreditsError(
          `Not enough tokens (available: ${adminBal}, requested: ${initialCredits})`
        );
      }
    }

    const safeLogo = actingUser.role === 'super_admin' ? sanitizeLogoDataUrl(logoDataUrl) : '';
    const cleanCompany =
      actingUser.role === 'super_admin' ? String(companyName || '').trim() : '';
    const timeoutMinutes = sanitizeSessionTimeoutMinutes(
      sessionTimeoutMinutes,
      DEFAULT_SESSION_TIMEOUT_MINUTES,
      { throwOnInvalid: sessionTimeoutMinutes !== undefined && sessionTimeoutMinutes !== '' }
    );

    const user = {
      username: cleanUser,
      displayName: String(displayName || '').trim() || cleanUser,
      companyName: cleanCompany,
      logoDataUrl: safeLogo,
      parentAdmin: ownerAdmin,
      role: targetRole,
      sessionTimeoutMinutes: timeoutMinutes,
      credits: initialCredits,
      active: true,
      passwordHash: hashPassword(password),
      createdAt: Date.now(),
    };
    this.users.push(user);

    if (adminObj && initialCredits > 0) {
      adminObj.credits -= initialCredits;
      this.recordLedger({
        username: adminObj.username,
        delta: -initialCredits,
        balanceAfter: adminObj.credits,
        reason: `Transferred to new staff @${cleanUser}`,
        by: adminObj.username,
      });
    }

    this.saveUsers();

    if (targetRole !== 'super_admin' && initialCredits > 0) {
      this.recordLedger({
        username: cleanUser,
        delta: initialCredits,
        balanceAfter: initialCredits,
        reason:
          actingUser.role === 'admin'
            ? `Initial tokens from @${actingUser.username}`
            : 'Initial tokens assigned by Super Admin',
        by: actingUser.username,
      });
    }

    this.emitChange();
    return this.toPublicUser(user);
  }

  adjustCredits(targetUsername, amount, reason = '', actingUser) {
    const cleanTarget = String(targetUsername || '').trim().toLowerCase();
    const target = this.users.find((u) => u.username === cleanTarget);
    if (!target) throw new Error('User not found');
    if (target.role === 'super_admin') {
      throw new Error('Super Admin has unlimited tokens');
    }

    const delta = Math.trunc(Number(amount));
    if (!Number.isFinite(delta) || delta === 0) {
      throw new Error('Token amount must be a non-zero integer');
    }

    if (actingUser.role === 'super_admin') {
      const current = Math.max(0, Math.floor(Number(target.credits) || 0));
      const nextBalance = current + delta;
      if (nextBalance < 0) {
        throw new Error(`Cannot deduct ${Math.abs(delta)} tokens (current balance: ${current})`);
      }
      target.credits = nextBalance;
      this.saveUsers();
      const entry = this.recordLedger({
        username: target.username,
        delta,
        balanceAfter: nextBalance,
        reason: String(reason || '').trim() || (delta > 0 ? 'Tokens added by Super Admin' : 'Tokens deducted by Super Admin'),
        by: actingUser.username,
      });
      this.emitChange();
      return { user: this.toPublicUser(target), entry };
    }

    if (actingUser.role === 'admin') {
      if (target.role !== 'staff' || target.parentAdmin !== actingUser.username) {
        throw new Error('Forbidden: Admins can only give or take tokens for their own staff');
      }
      const admin = this.users.find((u) => u.username === actingUser.username);
      const adminBal = Math.max(0, Math.floor(Number(admin.credits) || 0));
      const staffBal = Math.max(0, Math.floor(Number(target.credits) || 0));

      if (delta > 0 && adminBal < delta) {
        throw new InsufficientCreditsError(
          `Insufficient admin tokens (your balance: ${adminBal}, requested: ${delta})`
        );
      }
      if (delta < 0 && staffBal < Math.abs(delta)) {
        throw new Error(`Cannot take back ${Math.abs(delta)} tokens (staff balance: ${staffBal})`);
      }

      admin.credits = adminBal - delta;
      target.credits = staffBal + delta;
      this.saveUsers();

      const note = String(reason || '').trim();
      this.recordLedger({
        username: admin.username,
        delta: -delta,
        balanceAfter: admin.credits,
        reason: note || (delta > 0 ? `Sent tokens to staff @${target.username}` : `Reclaimed tokens from staff @${target.username}`),
        by: admin.username,
      });
      const staffEntry = this.recordLedger({
        username: target.username,
        delta,
        balanceAfter: target.credits,
        reason: note || (delta > 0 ? `Received tokens from @${admin.username}` : `Tokens reclaimed by @${admin.username}`),
        by: admin.username,
      });

      this.emitChange();
      return { user: this.toPublicUser(target), adminBalance: admin.credits, entry: staffEntry };
    }

    throw new Error('Permission denied');
  }

  consumeCreditForSession(username, reason = 'Generated support code') {
    const cleanUser = String(username || '').trim().toLowerCase();
    const user = this.users.find((u) => u.username === cleanUser);
    if (!user) throw new Error('User not found');
    if (user.active === false) throw new Error('Account suspended');
    if (user.role === 'super_admin') {
      return { remainingCredits: null };
    }

    const current = Math.max(0, Math.floor(Number(user.credits) || 0));
    if (current < 1) {
      throw new InsufficientCreditsError();
    }

    const nextBalance = current - 1;
    user.credits = nextBalance;
    this.saveUsers();
    this.recordLedger({
      username: user.username,
      delta: -1,
      balanceAfter: nextBalance,
      reason,
      by: user.username,
    });
    this.emitChange();
    return { remainingCredits: nextBalance };
  }

  updateUser(targetUsername, updates = {}, actingUser) {
    const cleanTarget = String(targetUsername || '').trim().toLowerCase();
    const target = this.users.find((u) => u.username === cleanTarget);
    if (!target) throw new Error('User not found');

    const isSuper = actingUser.role === 'super_admin';
    const isOwnStaff =
      actingUser.role === 'admin' &&
      target.role === 'staff' &&
      target.parentAdmin === actingUser.username;

    if (!isSuper && !isOwnStaff) {
      throw new Error('Permission denied');
    }

    if (typeof updates.active === 'boolean') {
      if (cleanTarget === actingUser.username && !updates.active) {
        throw new Error('You cannot suspend your own logged-in account');
      }
      if (target.role === 'super_admin' && !updates.active) {
        const activeSupers = this.users.filter((u) => u.role === 'super_admin' && u.active !== false).length;
        if (activeSupers <= 1) {
          throw new Error('Cannot suspend the last active Super Admin');
        }
      }
      target.active = updates.active;
    }

    if (typeof updates.displayName === 'string' && updates.displayName.trim()) {
      target.displayName = updates.displayName.trim();
    }

    if (updates.sessionTimeoutMinutes !== undefined) {
      target.sessionTimeoutMinutes = sanitizeSessionTimeoutMinutes(
        updates.sessionTimeoutMinutes,
        DEFAULT_SESSION_TIMEOUT_MINUTES,
        { throwOnInvalid: true }
      );
    }

    if (isSuper) {
      if (typeof updates.companyName === 'string') {
        target.companyName = sanitizeNoticeText(updates.companyName).slice(0, 64);
      }
      if (updates.logoDataUrl !== undefined) {
        target.logoDataUrl = sanitizeLogoDataUrl(updates.logoDataUrl);
      }
      if (updates.supportPhone !== undefined) {
        target.supportPhone = sanitizePhoneValue(updates.supportPhone, { allowPlus: true });
      }
      if (updates.supportWhatsapp !== undefined) {
        target.supportWhatsapp = sanitizePhoneValue(updates.supportWhatsapp, { allowPlus: false });
      }
      if (updates.selfcareUrl !== undefined) {
        target.selfcareUrl = sanitizeHttpsUrl(updates.selfcareUrl);
      }
      if (updates.plansUrl !== undefined) {
        target.plansUrl = sanitizeHttpsUrl(updates.plansUrl);
      }
      if (updates.tvOttUrl !== undefined) {
        target.tvOttUrl = sanitizeHttpsUrl(updates.tvOttUrl);
      }
      if (updates.speedtestUrl !== undefined) {
        target.speedtestUrl = sanitizeHttpsUrl(updates.speedtestUrl);
      }
      if (updates.noticeBanner !== undefined) {
        target.noticeBanner = sanitizeNoticeText(updates.noticeBanner);
      }
    }

    if (updates.password !== undefined && String(updates.password).length > 0) {
      if (String(updates.password).length < 6) {
        throw new Error('Password must be at least 6 characters');
      }
      target.passwordHash = hashPassword(updates.password);
    }

    this.saveUsers();
    this.emitChange();
    return this.toPublicUser(target);
  }

  updateNoticeBanner(actingUser, noticeText) {
    if (!actingUser || (actingUser.role !== 'super_admin' && actingUser.role !== 'admin')) {
      throw new Error('Only Admins and Super Admins can publish a notice banner');
    }
    const user = this.users.find((u) => u.username === actingUser.username);
    if (!user) throw new Error('User not found');
    user.noticeBanner = sanitizeNoticeText(noticeText);
    this.saveUsers();
    this.emitChange();
    return this.toPublicUser(user);
  }

  updateOwnSessionTimeout(username, minutes) {
    const clean = String(username || '').trim().toLowerCase();
    const user = this.users.find((u) => u.username === clean && u.active !== false);
    if (!user) throw new Error('User not found');
    user.sessionTimeoutMinutes = sanitizeSessionTimeoutMinutes(
      minutes,
      DEFAULT_SESSION_TIMEOUT_MINUTES,
      { throwOnInvalid: true }
    );
    this.saveUsers();
    this.emitChange();
    return this.toPublicUser(user);
  }

  changePassword(username, currentPassword, newPassword) {
    const user = this.users.find((u) => u.username === username);
    if (!user) throw new Error('User not found');
    if (!verifyPassword(currentPassword, user.passwordHash)) {
      throw new Error('Current password is incorrect');
    }
    if (!newPassword || String(newPassword).length < 6) {
      throw new Error('New password must be at least 6 characters');
    }
    user.passwordHash = hashPassword(newPassword);
    this.saveUsers();
  }

  deleteUser(targetUsername, actingUser) {
    const cleanTarget = String(targetUsername || '').trim().toLowerCase();
    if (cleanTarget === actingUser.username) {
      throw new Error('You cannot delete your own logged-in account');
    }
    const target = this.users.find((u) => u.username === cleanTarget);
    if (!target) throw new Error('User not found');

    const isSuper = actingUser.role === 'super_admin';
    const isOwnStaff =
      actingUser.role === 'admin' &&
      target.role === 'staff' &&
      target.parentAdmin === actingUser.username;

    if (!isSuper && !isOwnStaff) {
      throw new Error('Permission denied');
    }

    if (target.role === 'super_admin') {
      const superCount = this.users.filter((u) => u.role === 'super_admin').length;
      if (superCount <= 1) {
        throw new Error('Cannot delete the last Super Admin account');
      }
    }

    // Refund unused staff tokens back to their parent admin when deleted by that admin
    if (isOwnStaff && (target.credits || 0) > 0) {
      const admin = this.users.find((u) => u.username === actingUser.username);
      if (admin) {
        admin.credits = (admin.credits || 0) + target.credits;
        this.recordLedger({
          username: admin.username,
          delta: target.credits,
          balanceAfter: admin.credits,
          reason: `Refunded unused tokens from deleted staff @${target.username}`,
          by: admin.username,
        });
      }
    }

    this.users = this.users.filter((u) => u.username !== cleanTarget);
    this.saveUsers();
    this.emitChange();
  }

  getLedger(actingUser, filterUsername = '', limit = 150) {
    if (actingUser.role === 'super_admin') {
      const cleanFilter = String(filterUsername || '').trim().toLowerCase();
      const rows = cleanFilter ? this.ledger.filter((e) => e.username === cleanFilter) : this.ledger;
      return rows.slice(0, limit);
    }

    if (actingUser.role === 'admin') {
      const myStaffNames = new Set(
        this.users
          .filter((u) => u.role === 'staff' && u.parentAdmin === actingUser.username)
          .map((u) => u.username)
      );
      myStaffNames.add(actingUser.username);
      return this.ledger.filter((e) => myStaffNames.has(e.username)).slice(0, limit);
    }

    return this.ledger.filter((e) => e.username === actingUser.username).slice(0, limit);
  }
}

module.exports = {
  AuthManager,
  DEFAULT_SESSION_TIMEOUT_MINUTES,
  InsufficientCreditsError,
  SESSION_COOKIE_NAME,
  sanitizeHttpsUrl,
  sanitizeSessionTimeoutMinutes,
};
