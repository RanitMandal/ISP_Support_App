const crypto = require('crypto');

const fs = require('fs');
const path = require('path');

const DEFAULT_DURATION_MINUTES = Number(process.env.SESSION_DURATION_MINUTES || 30);
const MAX_ROUTER_PHOTO_BYTES = 650 * 1024;
const MAX_HISTORY_ENTRIES = 2000;

function isPrivateLanIpv4(ip) {
  const clean = String(ip || '').trim();
  const parts = clean.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

function sanitizeRouterIp(rawIp, fallback = '192.168.0.1') {
  const clean = String(rawIp || '').trim();
  return isPrivateLanIpv4(clean) ? clean : fallback;
}

function sanitizeShortText(raw, fallback = '', maxLen = 80) {
  const clean = String(raw ?? '')
    .replace(/[\x00-\x1F\x7F<>]/g, ' ')
    .trim()
    .slice(0, maxLen);
  return clean || fallback;
}

function sanitizeIntRange(raw, min, max, fallback = null) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

function sanitizeSecondaryRouters(rawList, primaryIp, fallbackList = []) {
  if (rawList === undefined) return fallbackList;
  const items = Array.isArray(rawList)
    ? rawList
    : String(rawList || '')
        .split(',')
        .map((s) => s.trim());
  const out = [];
  for (const item of items) {
    const clean = String(item || '').trim();
    const match = clean.match(/^([0-9.]+)(?::(\d{1,5}))?$/);
    if (!match) continue;
    const ip = match[1];
    const port = match[2] ? Number(match[2]) : null;
    if (!isPrivateLanIpv4(ip)) continue;
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) continue;
    const norm = port && port !== 80 ? `${ip}:${port}` : ip;
    if (norm !== primaryIp && !out.includes(norm)) {
      out.push(norm);
      if (out.length >= 8) break;
    }
  }
  return out;
}

function sanitizePhoneMeta(meta = {}, current = {}) {
  const routerIp =
    meta.routerIp !== undefined
      ? sanitizeRouterIp(meta.routerIp, current.routerIp || '192.168.0.1')
      : current.routerIp || '192.168.0.1';

  const routerPort =
    meta.routerPort !== undefined
      ? sanitizeIntRange(meta.routerPort, 1, 65535, current.routerPort || 80)
      : current.routerPort || 80;

  const routerScheme =
    meta.routerScheme !== undefined
      ? meta.routerScheme === 'https'
        ? 'https'
        : 'http'
      : current.routerScheme || 'http';

  return {
    deviceModel:
      meta.deviceModel !== undefined
        ? sanitizeShortText(meta.deviceModel, current.deviceModel || 'Android Phone', 64)
        : current.deviceModel || 'Android Phone',
    wifiName:
      meta.wifiName !== undefined
        ? sanitizeShortText(meta.wifiName, current.wifiName || 'Wi-Fi', 64)
        : current.wifiName || 'Wi-Fi',
    routerIp,
    routerPort,
    routerScheme,
    internetPath:
      meta.internetPath !== undefined
        ? sanitizeShortText(meta.internetPath, current.internetPath || 'Wi-Fi', 32)
        : current.internetPath || 'Wi-Fi',
    signalDbm:
      meta.signalDbm !== undefined ? sanitizeIntRange(meta.signalDbm, -127, 0, null) : current.signalDbm ?? null,
    signalQuality:
      meta.signalQuality !== undefined
        ? sanitizeShortText(meta.signalQuality, '', 24)
        : current.signalQuality || '',
    bandLabel:
      meta.bandLabel !== undefined
        ? sanitizeShortText(meta.bandLabel, '', 16)
        : current.bandLabel || '',
    linkSpeedMbps:
      meta.linkSpeedMbps !== undefined
        ? sanitizeIntRange(meta.linkSpeedMbps, 1, 20000, null)
        : current.linkSpeedMbps ?? null,
    packetLossPct:
      meta.packetLossPct !== undefined
        ? sanitizeIntRange(meta.packetLossPct, 0, 100, null)
        : current.packetLossPct ?? null,
    routerBrand:
      meta.routerBrand !== undefined
        ? sanitizeShortText(meta.routerBrand, current.routerBrand || '', 40)
        : current.routerBrand || '',
    secondaryRouters: sanitizeSecondaryRouters(
      meta.secondaryRouters,
      routerIp,
      current.secondaryRouters || []
    ),
  };
}

function detectImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  return null;
}

/**
 * In-memory store for 6-digit OTP codes, active WebSocket tunnels,
 * pending HTTP proxy requests, ONU photos, and persisted session history.
 */
class SessionStore {
  constructor({ durationMinutes = DEFAULT_DURATION_MINUTES, maxActiveSessions = 500, maxStoredSessions = 1500, dataDir = '' } = {}) {
    this.durationMinutes = durationMinutes;
    this.maxActiveSessions = maxActiveSessions;
    this.maxStoredSessions = maxStoredSessions;
    this.dataDir = dataDir ? String(dataDir) : '';
    this.historyFile = this.dataDir ? path.join(this.dataDir, 'session_history.json') : '';
    this.history = this.loadHistory();
    this.sessions = new Map(); // code -> session object
    this.slugIndex = new Map(); // slug -> code
    this.listeners = new Set();

    this.cleanupTimer = setInterval(() => this.sweepExpired(), 5000);
    if (this.cleanupTimer.unref) {
      this.cleanupTimer.unref();
    }
  }

  loadHistory() {
    if (!this.historyFile) return [];
    try {
      if (fs.existsSync(this.historyFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.historyFile, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore corrupt history file
    }
    return [];
  }

  saveHistory() {
    if (!this.historyFile) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.historyFile, JSON.stringify(this.history, null, 2), 'utf8');
    } catch {
      // Ignore write failures
    }
  }

  recordHistorySnapshot(session, reason) {
    if (!session || session._historyRecorded) return;
    session._historyRecorded = true;
    const entry = {
      code: session.code,
      customerName: session.customerName,
      customerId: session.customerId,
      createdBy: session.createdBy,
      ownerAdmin: session.ownerAdmin,
      status: session.status,
      endReason: sanitizeShortText(reason, 'Ended', 100),
      createdAt: session.createdAt,
      connectedAt: session.connectedAt,
      endedAt: session.endedAt || Date.now(),
      bytesUsed: session.bytesUsed,
      routerIp: session.phoneMeta?.routerIp || '',
      wifiName: session.phoneMeta?.wifiName || '',
      deviceModel: session.phoneMeta?.deviceModel || '',
      internetPath: session.phoneMeta?.internetPath || '',
      signalDbm: session.phoneMeta?.signalDbm ?? null,
      bandLabel: session.phoneMeta?.bandLabel || '',
      activityCount: (session.activityLogs || []).length,
      photoCount: (session.photos || []).length,
    };
    this.history.unshift(entry);
    if (this.history.length > MAX_HISTORY_ENTRIES) {
      this.history.length = MAX_HISTORY_ENTRIES;
    }
    this.saveHistory();
  }

  getHistory(limitOrOpts = 300) {
    const opts =
      typeof limitOrOpts === 'object' && limitOrOpts !== null
        ? limitOrOpts
        : { limit: limitOrOpts };
    const limit = Math.max(1, Math.min(2000, Number(opts.limit || 300)));
    const q = String(opts.q || '').trim().toLowerCase();
    const status = String(opts.status || '').trim().toLowerCase();

    let rows = this.history;
    if (status && ['waiting', 'connected', 'ended'].includes(status)) {
      rows = rows.filter((h) => String(h.status || '').toLowerCase() === status);
    }
    if (q) {
      rows = rows.filter((h) =>
        [h.customerName, h.customerId, h.code, h.createdBy, h.ownerAdmin, h.routerIp, h.wifiName]
          .some((field) => String(field || '').toLowerCase().includes(q))
      );
    }
    return rows.slice(0, limit);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emitChange(eventType, session) {
    const payload = {
      type: eventType,
      session: session ? this.toPublicSession(session) : null,
      sessions: this.listPublicSessions(),
    };
    for (const listener of this.listeners) {
      try {
        listener(payload);
      } catch {
        // Ignore subscriber errors so one broken panel client cannot break the store.
      }
    }
  }

  generateUniqueCode() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const existing = this.sessions.get(code);
      if (!existing || existing.status === 'ended') {
        return code;
      }
    }
    throw new Error('Unable to allocate unique 6-digit code');
  }

  createSession({ customerName = 'Customer', customerId = '', routerIpHint = '', createdBy = 'staff', ownerAdmin = '' } = {}) {
    let activeCount = 0;
    for (const s of this.sessions.values()) {
      if (s.status !== 'ended') activeCount++;
    }
    if (activeCount >= this.maxActiveSessions) {
      throw new Error('Maximum active session limit reached. End old sessions first.');
    }
    if (this.sessions.size >= this.maxStoredSessions) {
      for (const [oldCode, oldSession] of this.sessions.entries()) {
        if (oldSession.status === 'ended') {
          this.sessions.delete(oldCode);
          this.slugIndex.delete(oldSession.slug);
          if (this.sessions.size < this.maxStoredSessions) break;
        }
      }
    }

    const code = this.generateUniqueCode();
    const slug = `rx-${crypto.randomBytes(8).toString('hex')}`;
    const now = Date.now();

    const session = {
      code,
      slug,
      customerName: sanitizeShortText(customerName, 'Customer', 64),
      customerId: sanitizeShortText(customerId, '', 48),
      createdBy: sanitizeShortText(createdBy, 'staff', 32),
      ownerAdmin: sanitizeShortText(ownerAdmin, '', 32),
      routerIpHint: sanitizeRouterIp(routerIpHint, ''),
      status: 'waiting', // waiting | connected | ended
      createdAt: now,
      connectedAt: null,
      expiresAt: now + this.durationMinutes * 60 * 1000,
      endedAt: null,
      phoneMeta: {
        deviceModel: '',
        wifiName: '',
        routerIp: '',
        routerPort: 80,
        routerScheme: 'http',
        internetPath: '',
        signalDbm: null,
        signalQuality: '',
        bandLabel: '',
        linkSpeedMbps: null,
        packetLossPct: null,
        routerBrand: '',
        secondaryRouters: [],
      },
      bytesUsed: 0,
      extendCount: 0,
      activityLogs: [],
      proxyTraces: [],
      photos: [],
      phoneClaimed: false,
      ws: null,
      pendingRequests: new Map(),
      _historyRecorded: false,
    };

    this.sessions.set(code, session);
    this.slugIndex.set(slug, code);
    this.emitChange('session_created', session);
    return session;
  }

  getByCode(code) {
    if (!code) return null;
    const clean = String(code).replace(/\s+/g, '');
    return this.sessions.get(clean) || null;
  }

  getBySlug(slug) {
    if (!slug) return null;
    const code = this.slugIndex.get(String(slug).toLowerCase());
    return code ? this.getByCode(code) : null;
  }

  getByCodeOrSlug(identifier) {
    return this.getByCode(identifier) || this.getBySlug(identifier);
  }

  attachPhone(code, ws, meta = {}) {
    const session = this.getByCode(code);
    if (!session || session.status === 'ended') {
      return { ok: false, reason: 'Invalid or expired session code' };
    }

    // Lock each 6-digit code strictly to the first phone that connects.
    if (session.phoneClaimed) {
      return { ok: false, reason: 'Code already claimed by another device' };
    }

    const now = Date.now();
    session.phoneClaimed = true;
    session.ws = ws;
    session.status = 'connected';
    session.connectedAt = session.connectedAt || now;
    session.expiresAt = now + this.durationMinutes * 60 * 1000;
    session.phoneMeta = sanitizePhoneMeta(meta, {
      deviceModel: 'Android Phone',
      wifiName: 'Wi-Fi',
      routerIp: '192.168.0.1',
      internetPath: 'Wi-Fi',
    });

    this.addActivity(session, 'Phone connected — ready for technician');
    this.emitChange('phone_connected', session);
    return { ok: true, session };
  }

  updatePhoneMeta(code, meta = {}) {
    const session = this.getByCode(code);
    if (!session) return null;
    const prevIp = session.phoneMeta && session.phoneMeta.routerIp;
    const nextMeta = { ...meta };
    if (nextMeta.routerIp && nextMeta.routerIp !== prevIp && nextMeta.routerBrand === undefined) {
      nextMeta.routerBrand = '';
    }
    session.phoneMeta = sanitizePhoneMeta(nextMeta, session.phoneMeta);
    this.emitChange('session_updated', session);
    return session;
  }

  extendSession(code, extraMinutes = 15) {
    const session = this.getByCode(code);
    if (!session || session.status === 'ended') {
      throw new Error('Active session not found');
    }
    if ((session.extendCount || 0) >= 2) {
      throw new Error('Maximum 2 extensions reached for this session');
    }
    const mins = Math.max(5, Math.min(30, Math.floor(Number(extraMinutes) || 15)));
    const now = Date.now();
    const baseTime = Math.max(now, session.expiresAt);
    session.expiresAt = Math.min(now + 120 * 60 * 1000, baseTime + mins * 60 * 1000);
    session.extendCount = (session.extendCount || 0) + 1;
    this.addActivity(session, `Extended session by +${mins} minutes`);
    if (session.ws && session.ws.readyState === 1) {
      try {
        session.ws.send(JSON.stringify({ type: 'session_extended', expiresAt: session.expiresAt, extraMinutes: mins }));
      } catch {
        // Ignore send failure
      }
    }
    this.emitChange('session_updated', session);
    return session;
  }

  addRouterPhoto(code, { imageBase64, caption = '' } = {}) {
    const session = this.getByCode(code);
    if (!session || session.status === 'ended') return null;
    const raw = String(imageBase64 || '').trim();
    if (!raw || raw.length > MAX_ROUTER_PHOTO_BYTES * 1.45) {
      throw new Error('Router photo is empty or too large');
    }
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length || buf.length > MAX_ROUTER_PHOTO_BYTES) {
      throw new Error('Router photo exceeds 650 KB limit');
    }
    const mime = detectImageMime(buf);
    if (!mime) {
      throw new Error('Router photo must be JPEG or PNG');
    }

    const photo = {
      id: crypto.randomUUID(),
      mime,
      buffer: buf,
      caption: sanitizeShortText(caption, 'Router / ONU light status', 80),
      timestamp: Date.now(),
    };
    session.photos = [photo, ...(session.photos || [])].slice(0, 2);
    this.addActivity(session, 'Customer sent router/ONU LED photo');
    this.emitChange('photo_added', session);
    return photo;
  }

  getRouterPhoto(code, index = 0) {
    const session = this.getByCode(code);
    if (!session || !Array.isArray(session.photos)) return null;
    const idx = Math.max(0, Math.floor(Number(index) || 0));
    return session.photos[idx] || null;
  }

  addBytes(session, byteCount) {
    if (!session || !Number.isFinite(byteCount) || byteCount <= 0) return;
    session.bytesUsed += byteCount;
    this.emitChange('bytes_updated', session);
  }

  addActivity(session, message) {
    if (!session || !message) return null;
    const now = Date.now();
    const last = session.activityLogs[session.activityLogs.length - 1];
    if (last && last.message === message && now - last.timestamp < 5000) {
      return null;
    }

    const entry = {
      timestamp: now,
      timeLabel: new Date(now).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }),
      message,
    };
    session.activityLogs.push(entry);
    if (session.activityLogs.length > 50) {
      session.activityLogs.shift();
    }

    // Forward activity update to the connected phone app so customer sees live status.
    if (session.ws && session.ws.readyState === 1) {
      try {
        session.ws.send(
          JSON.stringify({
            type: 'activity_log',
            entry,
            bytesUsed: session.bytesUsed,
          })
        );
      } catch {
        // Ignore send failure
      }
    }

    this.emitChange('activity_added', session);
    return entry;
  }

  addProxyTrace(session, { method = 'GET', path = '/', status = 200, contentType = '', bytes = 0, error = '' } = {}) {
    if (!session) return null;
    if (!Array.isArray(session.proxyTraces)) {
      session.proxyTraces = [];
    }
    const now = Date.now();
    const trace = {
      timeLabel: new Date(now).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }),
      method: sanitizeShortText(method, 'GET', 10),
      path: sanitizeShortText(path, '/', 140),
      status: Math.max(0, Math.floor(Number(status) || 0)),
      contentType: sanitizeShortText(String(contentType || '').split(';')[0], '', 48),
      bytes: Math.max(0, Math.floor(Number(bytes) || 0)),
      error: sanitizeShortText(error, '', 180),
    };
    session.proxyTraces.push(trace);
    if (session.proxyTraces.length > 40) {
      session.proxyTraces.shift();
    }
    this.emitChange('trace_added', session);
    return trace;
  }

  endSession(code, reason = 'Ended by operator') {
    const session = this.getByCode(code);
    if (!session) return null;

    if (session.status !== 'ended') {
      session.status = 'ended';
      session.endedAt = Date.now();
      this.addActivity(session, reason);
      this.recordHistorySnapshot(session, reason);
    }

    for (const [reqId, pending] of session.pendingRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Session ended'));
      session.pendingRequests.delete(reqId);
    }

    if (session.ws) {
      try {
        if (session.ws.readyState === 1) {
          session.ws.send(JSON.stringify({ type: 'session_ended', reason }));
        }
        session.ws.close(1000, reason);
      } catch {
        // Ignore close errors
      }
      session.ws = null;
    }

    this.emitChange('session_ended', session);
    return session;
  }

  deleteSession(code) {
    const session = this.getByCode(code);
    if (!session) return false;
    if (session.status !== 'ended') {
      this.endSession(code, 'Code freed');
    }
    this.sessions.delete(session.code);
    this.slugIndex.delete(session.slug);
    this.emitChange('session_deleted', null);
    return true;
  }

  sweepExpired() {
    const now = Date.now();
    for (const session of this.sessions.values()) {
      if (session.status !== 'ended' && now >= session.expiresAt) {
        this.endSession(session.code, 'Session expired after 30 minutes');
      }
      // Remove ended sessions older than 2 hours to prevent unbounded memory growth.
      if (session.status === 'ended' && session.endedAt && now - session.endedAt > 2 * 60 * 60 * 1000) {
        this.sessions.delete(session.code);
        this.slugIndex.delete(session.slug);
      }
    }
  }

  toPublicSession(session) {
    return {
      code: session.code,
      slug: session.slug,
      customerName: session.customerName,
      customerId: session.customerId,
      createdBy: session.createdBy,
      ownerAdmin: session.ownerAdmin,
      status: session.status,
      createdAt: session.createdAt,
      connectedAt: session.connectedAt,
      expiresAt: session.expiresAt,
      endedAt: session.endedAt,
      secondsLeft:
        session.status === 'ended'
          ? 0
          : Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000)),
      phoneMeta: session.phoneMeta,
      bytesUsed: session.bytesUsed,
      activityLogs: session.activityLogs,
      proxyTraces: session.proxyTraces || [],
      photoCount: (session.photos || []).length,
      latestPhotoAt: session.photos && session.photos[0] ? session.photos[0].timestamp : null,
      extendCount: session.extendCount || 0,
      secondaryRouters: (session.phoneMeta && session.phoneMeta.secondaryRouters) || [],
    };
  }

  listPublicSessions() {
    return Array.from(this.sessions.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((s) => this.toPublicSession(s));
  }

  stop() {
    clearInterval(this.cleanupTimer);
    for (const code of Array.from(this.sessions.keys())) {
      this.endSession(code, 'Server shutting down');
    }
  }
}

module.exports = { SessionStore, isPrivateLanIpv4, sanitizeRouterIp };
