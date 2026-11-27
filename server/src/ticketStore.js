const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isPrivateLanIpv4 } = require('./sessionStore');

const ALLOWED_ISSUES = [
  'No Internet / Red LOS',
  'Slow Speed / Frequent Drop',
  'Wi-Fi Password / Range',
  'Billing / Plan Upgrade',
  'Router Setup / Other',
];

const ALLOWED_STATUSES = new Set(['open', 'in_progress', 'resolved']);
const MAX_TICKET_PHOTO_BYTES = 450 * 1024;

function safePrimitiveString(val, fallback = '', maxLen = 80) {
  if (val === undefined || val === null) return fallback;
  if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') {
    return fallback;
  }
  const clean = String(val)
    .replace(/[\x00-\x1F\x7F<>]/g, ' ')
    .trim()
    .slice(0, maxLen);
  return clean || fallback;
}

function sanitizePhone(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const digits = String(raw).replace(/[^\d]/g, '');
  if (digits.length < 10 || digits.length > 15) return '';
  return digits;
}

function sanitizeInt(raw, min, max, fallback = null) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'object') return fallback;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

function detectImageMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  return null;
}

/**
 * Stores customer callback / support tickets submitted from the mobile app
 * with strict input validation, tenant isolation, photo caps, and FIFO eviction.
 */
class TicketStore {
  constructor({ dataDir = '', maxTickets = 300 } = {}) {
    this.dataDir = dataDir ? String(dataDir) : '';
    this.maxTickets = maxTickets;
    this.ticketsFile = this.dataDir ? path.join(this.dataDir, 'tickets.json') : '';
    this.tickets = this.loadTickets();
    this.listeners = new Set();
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

  loadTickets() {
    if (!this.ticketsFile) return [];
    try {
      if (fs.existsSync(this.ticketsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.ticketsFile, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore corrupt ticket file
    }
    return [];
  }

  saveTickets() {
    if (!this.ticketsFile) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.ticketsFile, JSON.stringify(this.tickets, null, 2), 'utf8');
    } catch {
      // Ignore disk write failure
    }
  }

  createTicket(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Invalid ticket payload');
    }

    const customerName = safePrimitiveString(input.customerName, '', 64);
    const phone = sanitizePhone(input.phone);
    if (!customerName || customerName.length < 2) {
      throw new Error('Customer name is required (min 2 characters)');
    }
    if (!phone) {
      throw new Error('Valid 10-digit phone number is required');
    }

    const rawIssue = safePrimitiveString(input.issue, '', 64);
    const issue = ALLOWED_ISSUES.includes(rawIssue) ? rawIssue : 'Router Setup / Other';
    const notes = safePrimitiveString(input.notes, '', 280);
    const ownerAdmin = safePrimitiveString(input.ownerAdmin, '', 32).toLowerCase();

    let photoDataUrl = '';
    if (input.photoBase64 !== undefined && input.photoBase64 !== null && input.photoBase64 !== '') {
      if (typeof input.photoBase64 !== 'string' || input.photoBase64.length > MAX_TICKET_PHOTO_BYTES * 1.45) {
        throw new Error('Attachment photo is too large');
      }
      const cleanB64 = input.photoBase64.replace(/^data:image\/(?:png|jpeg|jpg);base64,/i, '').trim();
      const buf = Buffer.from(cleanB64, 'base64');
      if (!buf.length || buf.length > MAX_TICKET_PHOTO_BYTES) {
        throw new Error('Attachment photo exceeds 450 KB limit');
      }
      const mime = detectImageMime(buf);
      if (!mime) {
        throw new Error('Attachment photo must be JPEG or PNG');
      }
      photoDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    }

    const rawDiag = input.diagnostics && typeof input.diagnostics === 'object' && !Array.isArray(input.diagnostics)
      ? input.diagnostics
      : {};
    const routerIpRaw = safePrimitiveString(rawDiag.routerIp, '', 32);

    const ticket = {
      id: `TKT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      customerName,
      phone,
      issue,
      notes,
      ownerAdmin,
      status: 'open',
      assignedCode: '',
      assignedBy: '',
      hasPhoto: Boolean(photoDataUrl),
      photoDataUrl,
      diagnostics: {
        wifiName: safePrimitiveString(rawDiag.wifiName, '', 64),
        routerIp: isPrivateLanIpv4(routerIpRaw) ? routerIpRaw : '',
        signalDbm: sanitizeInt(rawDiag.signalDbm, -127, 0, null),
        bandLabel: safePrimitiveString(rawDiag.bandLabel, '', 16),
        packetLossPct: sanitizeInt(rawDiag.packetLossPct, 0, 100, null),
        gatewayLatencyMs: sanitizeInt(rawDiag.gatewayLatencyMs, 0, 60000, null),
        deviceModel: safePrimitiveString(rawDiag.deviceModel, '', 64),
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    this.tickets.unshift(ticket);
    if (this.tickets.length > this.maxTickets) {
      // Evict oldest resolved tickets first, otherwise trim tail
      const openIdx = [];
      for (let i = this.tickets.length - 1; i >= 0 && this.tickets.length > this.maxTickets; i--) {
        if (this.tickets[i].status === 'resolved') {
          this.tickets.splice(i, 1);
        } else {
          openIdx.push(i);
        }
      }
      if (this.tickets.length > this.maxTickets) {
        this.tickets.length = this.maxTickets;
      }
    }

    this.saveTickets();
    this.emitChange();
    return this.toPublicTicket(ticket);
  }

  toPublicTicket(t) {
    if (!t) return null;
    return {
      id: t.id,
      customerName: t.customerName,
      phone: t.phone,
      issue: t.issue,
      notes: t.notes,
      ownerAdmin: t.ownerAdmin || '',
      status: t.status,
      assignedCode: t.assignedCode || '',
      assignedBy: t.assignedBy || '',
      hasPhoto: Boolean(t.hasPhoto || t.photoDataUrl),
      diagnostics: t.diagnostics || {},
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
  }

  getById(id) {
    const clean = String(id || '').trim().toUpperCase();
    return this.tickets.find((t) => t.id === clean) || null;
  }

  getPhoto(id) {
    const t = this.getById(id);
    if (!t || !t.photoDataUrl) return null;
    const match = String(t.photoDataUrl).match(/^data:(image\/(?:png|jpeg));base64,(.+)$/i);
    if (!match) return null;
    return {
      mime: match[1].toLowerCase(),
      buffer: Buffer.from(match[2], 'base64'),
    };
  }

  listPublicTickets() {
    return this.tickets.map((t) => this.toPublicTicket(t));
  }

  assignCode(id, code, actorUsername) {
    const t = this.getById(id);
    if (!t) throw new Error('Ticket not found');
    t.assignedCode = String(code || '').trim();
    t.assignedBy = String(actorUsername || '').trim();
    t.status = 'in_progress';
    t.updatedAt = Date.now();
    this.saveTickets();
    this.emitChange();
    return this.toPublicTicket(t);
  }

  updateStatus(id, status) {
    const t = this.getById(id);
    if (!t) throw new Error('Ticket not found');
    const clean = String(status || '').trim().toLowerCase();
    if (!ALLOWED_STATUSES.has(clean)) {
      throw new Error('Invalid ticket status');
    }
    t.status = clean;
    t.updatedAt = Date.now();
    this.saveTickets();
    this.emitChange();
    return this.toPublicTicket(t);
  }
}

module.exports = { TicketStore, ALLOWED_ISSUES };
