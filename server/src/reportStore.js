const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isPrivateLanIpv4 } = require('./sessionStore');

function safeStr(val, fallback = '', maxLen = 64) {
  if (val === undefined || val === null) return fallback;
  if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') return fallback;
  const clean = String(val)
    .replace(/[\x00-\x1F\x7F<>]/g, ' ')
    .trim()
    .slice(0, maxLen);
  return clean || fallback;
}

function safeNum(val, min, max, decimals = 0, fallback = null) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'object') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  if (decimals <= 0) return Math.round(n);
  const f = Math.pow(10, decimals);
  return Math.round(n * f) / f;
}

function safePhoneOptional(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const digits = String(raw).replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.length < 10 || digits.length > 15) return '';
  return digits;
}

/**
 * Stores customer field diagnostics reports (nearby Wi-Fi channel scan, Wi-Fi speedtest,
 * mobile data signal strength & speed, and local router diagnostics) with strict bounds.
 */
class ReportStore {
  constructor({ dataDir = '', maxReports = 300 } = {}) {
    this.dataDir = dataDir ? String(dataDir) : '';
    this.maxReports = maxReports;
    this.reportsFile = this.dataDir ? path.join(this.dataDir, 'diagnostics_reports.json') : '';
    this.reports = this.loadReports();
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

  loadReports() {
    if (!this.reportsFile) return [];
    try {
      if (fs.existsSync(this.reportsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.reportsFile, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore corrupt file
    }
    return [];
  }

  saveReports() {
    if (!this.reportsFile) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.reportsFile, JSON.stringify(this.reports, null, 2), 'utf8');
    } catch {
      // Ignore write failures
    }
  }

  createReport(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Invalid diagnostics report payload');
    }

    const customerName = safeStr(input.customerName, 'Customer', 64);
    const phone = safePhoneOptional(input.phone);
    const ownerAdmin = safeStr(input.ownerAdmin, '', 32).toLowerCase();
    const notes = safeStr(input.notes, '', 240);

    const wRaw = input.wifi && typeof input.wifi === 'object' && !Array.isArray(input.wifi) ? input.wifi : {};
    const mRaw = input.mobile && typeof input.mobile === 'object' && !Array.isArray(input.mobile) ? input.mobile : {};
    const nRaw = Array.isArray(input.nearbyWifi) ? input.nearbyWifi : [];

    const gwRaw = safeStr(wRaw.gatewayIp, '', 32);
    const wifi = {
      ssid: safeStr(wRaw.ssid, 'Not connected', 64),
      gatewayIp: isPrivateLanIpv4(gwRaw) ? gwRaw : '',
      rssiDbm: safeNum(wRaw.rssiDbm, -127, 0, 0, null),
      quality: safeStr(wRaw.quality, '', 24),
      band: safeStr(wRaw.band, '', 16),
      linkSpeedMbps: safeNum(wRaw.linkSpeedMbps, 1, 20000, 0, null),
      gatewayPingMs: safeNum(wRaw.gatewayPingMs, 0, 60000, 0, null),
      packetLossPct: safeNum(wRaw.packetLossPct, 0, 100, 0, null),
      downloadMbps: safeNum(wRaw.downloadMbps, 0, 20000, 2, null),
      uploadMbps: safeNum(wRaw.uploadMbps, 0, 20000, 2, null),
      serverPingMs: safeNum(wRaw.serverPingMs, 0, 60000, 0, null),
    };

    const mobile = {
      networkType: safeStr(mRaw.networkType, 'Unknown', 24),
      signalDbm: safeNum(mRaw.signalDbm, -150, 0, 0, null),
      signalLevel: safeNum(mRaw.signalLevel, 0, 4, 0, null),
      downstreamKbps: safeNum(mRaw.downstreamKbps, 0, 20000000, 0, null),
      downloadMbps: safeNum(mRaw.downloadMbps, 0, 20000, 2, null),
      uploadMbps: safeNum(mRaw.uploadMbps, 0, 20000, 2, null),
      serverPingMs: safeNum(mRaw.serverPingMs, 0, 60000, 0, null),
    };

    const nearbyWifi = [];
    for (const ap of nRaw) {
      if (!ap || typeof ap !== 'object' || Array.isArray(ap)) continue;
      nearbyWifi.push({
        ssid: safeStr(ap.ssid, '(Hidden SSID)', 48),
        band: safeStr(ap.band, '', 12),
        channel: safeNum(ap.channel, 1, 233, 0, null),
        rssiDbm: safeNum(ap.rssiDbm, -127, 0, 0, null),
        frequencyMhz: safeNum(ap.frequencyMhz, 2400, 7200, 0, null),
      });
      if (nearbyWifi.length >= 25) break;
    }

    const report = {
      id: `RPT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      customerName,
      phone,
      ownerAdmin,
      notes,
      deviceModel: safeStr(input.deviceModel, 'Android', 64),
      wifi,
      mobile,
      nearbyWifi,
      assignedCode: '',
      createdAt: Date.now(),
    };

    this.reports.unshift(report);
    if (this.reports.length > this.maxReports) {
      this.reports.length = this.maxReports;
    }
    this.saveReports();
    this.emitChange();
    return report;
  }

  getById(id) {
    const clean = String(id || '').trim().toUpperCase();
    return this.reports.find((r) => r.id === clean) || null;
  }

  assignCode(id, code) {
    const r = this.getById(id);
    if (!r) throw new Error('Diagnostics report not found');
    r.assignedCode = String(code || '').trim();
    this.saveReports();
    this.emitChange();
    return r;
  }

  listPublicReports() {
    return this.reports;
  }
}

module.exports = { ReportStore };
