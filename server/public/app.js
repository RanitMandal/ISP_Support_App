const state = {
  user: null,
  sessions: [],
  lanIps: [],
  wildcardDomain: null,
  ws: null,
  usersCache: [],
  pendingLogoDataUrl: undefined,
};

const el = {
  faviconLink: document.getElementById('faviconLink'),
  topbarLogoImg: document.getElementById('topbarLogoImg'),
  topbarCompanyName: document.getElementById('topbarCompanyName'),
  bannerBrandTitle: document.getElementById('bannerBrandTitle'),
  serverBadge: document.getElementById('serverBadge'),
  serverBadgeText: document.getElementById('serverBadgeText'),
  creditBadge: document.getElementById('creditBadge'),
  lanInfoText: document.getElementById('lanInfoText'),
  loggedUserBadge: document.getElementById('loggedUserBadge'),
  btnSessionHistory: document.getElementById('btnSessionHistory'),
  btnNoticeBanner: document.getElementById('btnNoticeBanner'),
  btnManageUsers: document.getElementById('btnManageUsers'),
  connectedCount: document.getElementById('connectedCount'),
  waitingCount: document.getElementById('waitingCount'),
  connectedList: document.getElementById('connectedList'),
  codesTableBody: document.getElementById('codesTableBody'),
  createModal: document.getElementById('createModal'),
  createCodeCreditNote: document.getElementById('createCodeCreditNote'),
  createCodeError: document.getElementById('createCodeError'),
  createSessionForm: document.getElementById('createSessionForm'),
  btnCreateCodeSubmit: document.getElementById('btnCreateCodeSubmit'),
  customerName: document.getElementById('customerName'),
  customerId: document.getElementById('customerId'),
  logModal: document.getElementById('logModal'),
  logModalTitle: document.getElementById('logModalTitle'),
  logModalBody: document.getElementById('logModalBody'),
  accountModal: document.getElementById('accountModal'),
  changePasswordForm: document.getElementById('changePasswordForm'),
  passwordError: document.getElementById('passwordError'),
  usersModal: document.getElementById('usersModal'),
  usersModalTitle: document.getElementById('usersModalTitle'),
  usersModalNote: document.getElementById('usersModalNote'),
  usersError: document.getElementById('usersError'),
  usersList: document.getElementById('usersList'),
  createUserForm: document.getElementById('createUserForm'),
  newCompanyName: document.getElementById('newCompanyName'),
  newUserRole: document.getElementById('newUserRole'),
  newParentAdmin: document.getElementById('newParentAdmin'),
  newUserCredits: document.getElementById('newUserCredits'),
  rechargeModal: document.getElementById('rechargeModal'),
  rechargeTitle: document.getElementById('rechargeTitle'),
  rechargeSubNote: document.getElementById('rechargeSubNote'),
  rechargeError: document.getElementById('rechargeError'),
  rechargeForm: document.getElementById('rechargeForm'),
  rechargeUsername: document.getElementById('rechargeUsername'),
  rechargeAmount: document.getElementById('rechargeAmount'),
  rechargeReason: document.getElementById('rechargeReason'),
  brandingModal: document.getElementById('brandingModal'),
  brandingTitle: document.getElementById('brandingTitle'),
  brandingError: document.getElementById('brandingError'),
  brandingForm: document.getElementById('brandingForm'),
  brandingUsername: document.getElementById('brandingUsername'),
  brandingCompanyName: document.getElementById('brandingCompanyName'),
  brandingSupportPhone: document.getElementById('brandingSupportPhone'),
  brandingSupportWhatsapp: document.getElementById('brandingSupportWhatsapp'),
  brandingSpeedtestUrl: document.getElementById('brandingSpeedtestUrl'),
  brandingSelfcareUrl: document.getElementById('brandingSelfcareUrl'),
  brandingPlansUrl: document.getElementById('brandingPlansUrl'),
  brandingTvOttUrl: document.getElementById('brandingTvOttUrl'),
  brandingNoticeBanner: document.getElementById('brandingNoticeBanner'),
  brandingLogoFile: document.getElementById('brandingLogoFile'),
  brandingPreviewImg: document.getElementById('brandingPreviewImg'),
  noticeModal: document.getElementById('noticeModal'),
  noticeError: document.getElementById('noticeError'),
  noticeForm: document.getElementById('noticeForm'),
  noticeBannerInput: document.getElementById('noticeBannerInput'),
  photoModal: document.getElementById('photoModal'),
  photoTitle: document.getElementById('photoTitle'),
  photoGallery: document.getElementById('photoGallery'),
  historyModal: document.getElementById('historyModal'),
  historyList: document.getElementById('historyList'),
  ledgerModal: document.getElementById('ledgerModal'),
  ledgerList: document.getElementById('ledgerList'),
  toast: document.getElementById('toast'),
};

function formatCode(code) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

function formatTimer(seconds) {
  const s = Math.max(0, Number(seconds || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimeAgo(ts) {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ago`;
}

function buildOpenDeepLink(code) {
  return `${window.location.origin}/open/${code}`;
}

function buildRouterUrl(session) {
  if (state.wildcardDomain) {
    return `${window.location.protocol}//${session.slug}.${state.wildcardDomain}/`;
  }
  return `${window.location.origin}/r/${session.code}/`;
}

function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.toast.classList.add('hidden'), 2600);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function roleLabel(role) {
  if (role === 'super_admin') return 'Super Admin';
  if (role === 'admin') return 'Admin (Reseller)';
  return 'Staff';
}

function applyWhiteLabelBranding() {
  if (!state.user) return;
  const company = state.user.effectiveCompanyName || 'Sundaram Broadband';
  const customLogo = state.user.effectiveLogoDataUrl;

  document.title = `${company} — Remote Router Login Panel`;
  el.bannerBrandTitle.textContent = `${company}:`;

  if (customLogo) {
    el.topbarLogoImg.src = customLogo;
    el.faviconLink.href = customLogo;
    el.topbarCompanyName.textContent = company;
    el.topbarCompanyName.classList.remove('hidden');
  } else {
    el.topbarLogoImg.src = '/panel/assets/logo-banner.png';
    el.faviconLink.href = '/panel/assets/logo-icon.png';
    if (company !== 'Sundaram Broadband') {
      el.topbarCompanyName.textContent = company;
      el.topbarCompanyName.classList.remove('hidden');
    } else {
      el.topbarCompanyName.classList.add('hidden');
    }
  }
}

function renderUserHeader() {
  if (!state.user) return;
  applyWhiteLabelBranding();

  const display =
    state.user.displayName && state.user.displayName !== state.user.username
      ? `${state.user.displayName} (${state.user.username})`
      : state.user.username;
  el.loggedUserBadge.textContent = `${display} · ${roleLabel(state.user.role)}`;

  if (state.user.role === 'super_admin') {
    el.creditBadge.textContent = 'Tokens: Unlimited';
    el.creditBadge.className = 'credit-pill';
    el.btnManageUsers.textContent = 'Admins, Branding & Tokens';
    el.btnManageUsers.classList.remove('hidden');
    el.btnNoticeBanner.classList.remove('hidden');
  } else if (state.user.role === 'admin') {
    const credits = Number(state.user.credits || 0);
    el.creditBadge.textContent = `Tokens: ${credits}`;
    el.creditBadge.className = `credit-pill ${credits > 0 ? 'ok' : 'empty'}`;
    el.btnManageUsers.textContent = 'My Staff & Tokens';
    el.btnManageUsers.classList.remove('hidden');
    el.btnNoticeBanner.classList.remove('hidden');
  } else {
    const credits = Number(state.user.credits || 0);
    el.creditBadge.textContent = `Tokens: ${credits}`;
    el.creditBadge.className = `credit-pill ${credits > 0 ? 'ok' : 'empty'}`;
    el.btnManageUsers.classList.add('hidden');
    el.btnNoticeBanner.classList.add('hidden');
  }

  const noticeText = (state.user.effectiveBranding && state.user.effectiveBranding.noticeBanner) || '';
  el.btnNoticeBanner.textContent = noticeText ? 'Notice (On)' : 'Notice';
}

function render() {
  renderUserHeader();

  const connected = state.sessions.filter((s) => s.status === 'connected');
  const waiting = state.sessions.filter((s) => s.status === 'waiting');

  el.connectedCount.textContent = String(connected.length);
  el.waitingCount.textContent = String(waiting.length);

  if (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    el.lanInfoText.innerHTML = `Portal active at <code>${escapeHtml(window.location.origin)}</code>`;
  } else if (state.lanIps.length) {
    const port = window.location.port ? `:${window.location.port}` : '';
    el.lanInfoText.innerHTML = `Local server running on <code>http://${escapeHtml(state.lanIps[0])}${port}</code>`;
  }

  if (connected.length === 0) {
    el.connectedList.innerHTML = `<div class="empty-state">No active router tunnels right now. Generate a 6-digit code and ask your customer to enter it in the app.</div>`;
  } else {
    el.connectedList.innerHTML = connected
      .map((s) => {
        const meta = s.phoneMeta || {};
        const routerUrl = buildRouterUrl(s);
        const customerLabel = s.customerId
          ? `${escapeHtml(s.customerName)} · ${escapeHtml(s.customerId)}`
          : escapeHtml(s.customerName);
        const sigDbm = meta.signalDbm;
        const sigClass =
          sigDbm === null || sigDbm === undefined
            ? ''
            : sigDbm >= -67
            ? ''
            : sigDbm >= -78
            ? 'weak'
            : 'poor';
        const signalPill =
          sigDbm !== null && sigDbm !== undefined
            ? `<span class="signal-pill ${sigClass}">${escapeHtml(String(sigDbm))} dBm · ${escapeHtml(meta.signalQuality || 'OK')}${meta.bandLabel ? ' · ' + escapeHtml(meta.bandLabel) : ''}</span>`
            : '';
        const speedLossText = [
          meta.linkSpeedMbps ? `${meta.linkSpeedMbps} Mbps` : '',
          meta.packetLossPct !== null && meta.packetLossPct !== undefined ? `Loss ${meta.packetLossPct}%` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        const routerList = Array.from(
          new Set([meta.routerIp || '192.168.0.1', ...(Array.isArray(meta.secondaryRouters) ? meta.secondaryRouters : [])])
        );
        const routerSwitcher =
          routerList.length > 1
            ? `<select class="router-switch-select" onchange="switchTargetRouter('${s.code}', this.value)" title="Switch active LAN router">${routerList
                .map(
                  (ip) =>
                    `<option value="${escapeHtml(ip)}" ${ip === meta.routerIp ? 'selected' : ''}>Target: ${escapeHtml(ip)}</option>`
                )
                .join('')}</select>`
            : '';
        const photoBtn =
          Number(s.photoCount || 0) > 0
            ? `<button class="btn btn-ghost btn-sm" onclick="openPhotoModal('${s.code}')">ONU Photo (${s.photoCount})</button>`
            : '';

        return `
          <div class="connected-item" data-code="${s.code}">
            <div class="connected-main">
              <span class="status-indicator"></span>
              <div>
                <div class="customer-title">${customerLabel} ${signalPill}</div>
                <div class="customer-meta">
                  Connected · router <strong>${escapeHtml(meta.routerIp || '192.168.0.1')}</strong>
                  · ${escapeHtml(meta.wifiName || 'Wi-Fi')}
                  · ${escapeHtml(meta.internetPath || 'Wi-Fi')}
                  · ${escapeHtml(meta.deviceModel || 'Android')}
                  ${speedLossText ? `· ${escapeHtml(speedLossText)}` : ''}
                  · ${formatBytes(s.bytesUsed)}
                </div>
              </div>
            </div>
            <div class="connected-actions">
              <span class="timer-badge" data-expires="${s.expiresAt}">${formatTimer(s.secondsLeft)}</span>
              ${routerSwitcher}
              ${photoBtn}
              <button class="btn btn-ghost btn-sm" onclick="openLogModal('${s.code}')">Activity</button>
              <a class="btn btn-primary btn-sm" href="${routerUrl}" target="_blank" rel="noopener">Open router</a>
              <button class="btn btn-danger-outline btn-sm" onclick="endSession('${s.code}')">End</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  if (state.sessions.length === 0) {
    el.codesTableBody.innerHTML = `<tr><td colspan="7" class="empty-cell">No codes generated yet. Click <strong>+ Generate 6-digit code</strong> above.</td></tr>`;
  } else {
    el.codesTableBody.innerHTML = state.sessions
      .map((s) => {
        const meta = s.phoneMeta || {};
        const statusLabel =
          s.status === 'connected' ? 'Busy (Connected)' : s.status === 'waiting' ? 'Waiting' : 'Ended';
        const customerLabel = s.customerId
          ? `${escapeHtml(s.customerName)} · ${escapeHtml(s.customerId)}`
          : escapeHtml(s.customerName);
        const phoneSummary =
          s.status === 'waiting'
            ? 'Not used yet'
            : `${escapeHtml(meta.deviceModel || 'Android')} · ${escapeHtml(meta.internetPath || 'Wi-Fi')}${
                meta.signalDbm !== null && meta.signalDbm !== undefined ? ` · ${meta.signalDbm} dBm` : ''
              }`;
        const ownerTag = s.ownerAdmin && s.ownerAdmin !== s.createdBy
          ? `${escapeHtml(s.createdBy)} (${escapeHtml(s.ownerAdmin)})`
          : escapeHtml(s.createdBy || 'staff');

        return `
          <tr>
            <td><span class="code-chip">${formatCode(s.code)}</span></td>
            <td>${customerLabel}</td>
            <td><span class="pill ${s.status}">${statusLabel}</span></td>
            <td>${phoneSummary}</td>
            <td>${ownerTag}</td>
            <td>${formatTimeAgo(s.createdAt)}</td>
            <td class="right">
              <button class="btn btn-ghost btn-sm" onclick="shareWhatsAppCode('${s.code}')">WhatsApp</button>
              <button class="btn btn-ghost btn-sm" onclick="copyOpenLink('${s.code}')">Copy link</button>
              <button class="btn btn-ghost btn-sm" onclick="copyCode('${s.code}')">Copy code</button>
              <button class="btn btn-ghost btn-sm" onclick="freeSession('${s.code}')">Press to free it</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }
}

async function apiFetch(url, opts = {}) {
  const res = await fetch(url, opts);
  if (res.status === 401) {
    window.location.replace(`/panel/login.html?next=${encodeURIComponent(window.location.pathname)}`);
    throw new Error('Authentication required');
  }
  return res;
}

function connectPanelSocket() {
  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/panel`);
  state.ws = ws;

  ws.onopen = () => {
    el.serverBadge.querySelector('.dot').className = 'dot online';
    el.serverBadgeText.textContent = 'Server Online';
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === 'snapshot') {
        state.sessions = data.sessions || [];
        state.lanIps = data.lanIps || [];
        state.wildcardDomain = data.wildcardDomain || null;
        if (data.user) state.user = data.user;
        render();
      }
    } catch {
      // Ignore malformed payload
    }
  };

  ws.onclose = () => {
    el.serverBadge.querySelector('.dot').className = 'dot offline';
    el.serverBadgeText.textContent = 'Reconnecting...';
    setTimeout(connectPanelSocket, 2500);
  };
}

setInterval(() => {
  document.querySelectorAll('.timer-badge[data-expires]').forEach((node) => {
    const expires = Number(node.getAttribute('data-expires'));
    const secs = Math.max(0, Math.floor((expires - Date.now()) / 1000));
    node.textContent = formatTimer(secs);
  });
}, 1000);

window.copyCode = async (code) => {
  try {
    await navigator.clipboard.writeText(code);
    showToast(`Copied code ${formatCode(code)}`);
  } catch {
    showToast(`Code: ${code}`);
  }
};

window.endSession = async (code) => {
  await apiFetch(`/api/sessions/${code}/end`, { method: 'POST' });
  showToast(`Session ${formatCode(code)} ended`);
};

window.freeSession = async (code) => {
  await apiFetch(`/api/sessions/${code}`, { method: 'DELETE' });
  showToast(`Code ${formatCode(code)} freed`);
};

window.openLogModal = (code) => {
  const session = state.sessions.find((s) => s.code === code);
  if (!session) return;
  el.logModalTitle.textContent = `Activity — ${session.customerName} (${formatCode(code)})`;
  const logs = session.activityLogs || [];
  el.logModalBody.innerHTML = logs.length
    ? logs
        .map(
          (l) => `
      <div class="log-row">
        <span class="log-time">${escapeHtml(l.timeLabel || '')}</span>
        <span>${escapeHtml(l.message)}</span>
      </div>`
        )
        .join('')
    : '<div class="empty-state">No activity yet.</div>';
  el.logModal.classList.remove('hidden');
};

window.setRechargeAmount = (amt) => {
  el.rechargeAmount.value = String(amt);
};

window.openRechargeModal = (username, displayName, currentCredits) => {
  el.rechargeError.classList.add('hidden');
  el.rechargeUsername.value = username;
  el.rechargeTitle.textContent = `Give / Take Tokens — ${displayName || username}`;
  if (state.user && state.user.role === 'admin') {
    el.rechargeSubNote.textContent = `Your Admin balance: ${state.user.credits} tokens · Staff balance: ${currentCredits} tokens (transfer between you & your staff)`;
    el.rechargeSubNote.classList.remove('hidden');
  } else {
    el.rechargeSubNote.textContent = `Super Admin action · Current balance for @${username}: ${currentCredits} tokens`;
    el.rechargeSubNote.classList.remove('hidden');
  }
  el.rechargeAmount.value = '10';
  el.rechargeReason.value = '';
  el.rechargeModal.classList.remove('hidden');
};

window.copyOpenLink = async (code) => {
  const link = buildOpenDeepLink(code);
  try {
    await navigator.clipboard.writeText(link);
    showToast(`Copied 1-tap link for ${formatCode(code)}`);
  } catch {
    showToast(link);
  }
};

window.shareWhatsAppCode = (code) => {
  const session = state.sessions.find((s) => s.code === code);
  const company = (state.user && state.user.effectiveCompanyName) || 'Sundaram Broadband';
  const link = buildOpenDeepLink(code);
  const customer = session && session.customerName ? ` ${session.customerName}` : '';
  const text = `Hello${customer}, please open ${company} Remote Support app and tap this link to connect (${formatCode(code)}): ${link}`;
  window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
};

window.switchTargetRouter = async (code, routerIp) => {
  const res = await apiFetch(`/api/sessions/${code}/target-router`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routerIp }),
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(data.error || 'Could not switch router');
    return;
  }
  showToast(`Switched ${formatCode(code)} to ${routerIp}`);
};

window.openPhotoModal = (code) => {
  const session = state.sessions.find((s) => s.code === code);
  if (!session) return;
  const count = Number(session.photoCount || 0);
  el.photoTitle.textContent = `Router / ONU Photos — ${session.customerName} (${formatCode(code)})`;
  if (!count) {
    el.photoGallery.innerHTML = '<div class="empty-state">No photos uploaded in this session yet.</div>';
  } else {
    const metaList = session.photoMeta || [];
    const cards = [];
    for (let i = count - 1; i >= 0; i--) {
      const m = metaList[i] || {};
      const timeStr = m.uploadedAt ? new Date(m.uploadedAt).toLocaleTimeString() : '';
      const src = `/api/sessions/${encodeURIComponent(code)}/photo/${i}?t=${Date.now()}`;
      cards.push(`
        <div class="photo-card">
          <img src="${src}" alt="ONU LED Photo ${i + 1}" class="photo-preview" />
          <div class="photo-caption">${escapeHtml(m.caption || 'Router / ONU Photo')} ${timeStr ? '· ' + escapeHtml(timeStr) : ''}</div>
        </div>
      `);
    }
    el.photoGallery.innerHTML = cards.join('');
  }
  el.photoModal.classList.remove('hidden');
};

window.openBrandingModal = (username) => {
  const target = state.usersCache.find((u) => u.username === username);
  if (!target) return;
  const eff = target.effectiveBranding || {};
  el.brandingError.classList.add('hidden');
  el.brandingUsername.value = target.username;
  el.brandingTitle.textContent = `White-Label Branding — @${target.username}`;
  el.brandingCompanyName.value = target.companyName || eff.companyName || '';
  el.brandingSupportPhone.value = target.supportPhone || eff.supportPhone || '';
  el.brandingSupportWhatsapp.value = target.supportWhatsapp || eff.supportWhatsapp || '';
  el.brandingSpeedtestUrl.value = target.speedtestUrl || eff.speedtestUrl || '';
  el.brandingSelfcareUrl.value = target.selfcareUrl || eff.selfcareUrl || '';
  el.brandingPlansUrl.value = target.plansUrl || eff.plansUrl || '';
  el.brandingTvOttUrl.value = target.tvOttUrl || eff.tvOttUrl || '';
  el.brandingNoticeBanner.value = target.noticeBanner || '';
  el.brandingNoticeBanner.placeholder = eff.noticeBanner || 'Leave blank to hide notice banner in customer app';
  el.brandingLogoFile.value = '';
  state.pendingLogoDataUrl = undefined;
  el.brandingPreviewImg.src = target.logoDataUrl || '/panel/assets/logo-icon.png';
  el.brandingModal.classList.remove('hidden');
};

window.toggleUserActive = async (username, nextActive) => {
  el.usersError.classList.add('hidden');
  const res = await apiFetch(`/api/users/${encodeURIComponent(username)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active: nextActive }),
  });
  const data = await res.json();
  if (!res.ok) {
    el.usersError.textContent = data.error || 'Update failed';
    el.usersError.classList.remove('hidden');
    return;
  }
  showToast(`${username} ${nextActive ? 'activated' : 'suspended'}`);
  loadUsersList();
};

window.resetUserPassword = async (username) => {
  const newPassword = window.prompt(`Enter new password for @${username} (min 6 characters):`);
  if (!newPassword) return;
  el.usersError.classList.add('hidden');
  const res = await apiFetch(`/api/users/${encodeURIComponent(username)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: newPassword }),
  });
  const data = await res.json();
  if (!res.ok) {
    el.usersError.textContent = data.error || 'Could not reset password';
    el.usersError.classList.remove('hidden');
    return;
  }
  showToast(`Password updated for @${username}`);
};

window.removeStaffUser = async (username) => {
  if (!window.confirm(`Delete account "@${username}"?`)) return;
  el.usersError.classList.add('hidden');
  const res = await apiFetch(`/api/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
  const data = await res.json();
  if (!res.ok) {
    el.usersError.textContent = data.error || 'Could not remove user';
    el.usersError.classList.remove('hidden');
    return;
  }
  showToast(`Removed @${username}`);
  loadUsersList();
};

function configureUsersModalForRole() {
  if (!state.user) return;
  const isSuper = state.user.role === 'super_admin';

  if (isSuper) {
    el.usersModalTitle.textContent = 'Super Admin — Reseller Admins, Staff, Logos & Tokens';
    el.usersModalNote.textContent = 'Create Admin (reseller company) or Staff accounts, set custom Company Name & Logo per user, and give/take tokens from anyone.';
    el.usersModalNote.classList.remove('hidden');
    el.newCompanyName.classList.remove('hidden');
    el.newUserRole.innerHTML = `
      <option value="admin">Admin (Reseller Company)</option>
      <option value="staff">Staff (Technician)</option>
      <option value="super_admin">Super Admin</option>
    `;
  } else {
    el.usersModalTitle.textContent = 'Admin — My Staff & Token Transfer';
    el.usersModalNote.textContent = `Your Admin Balance: ${state.user.credits} tokens. Giving tokens to your staff transfers from your balance; taking tokens returns them to you.`;
    el.usersModalNote.classList.remove('hidden');
    el.newCompanyName.classList.add('hidden');
    el.newUserRole.innerHTML = `<option value="staff">Staff (Technician)</option>`;
    el.newParentAdmin.classList.add('hidden');
  }
  syncCreateFormControls();
}

function syncCreateFormControls() {
  const isSuper = state.user && state.user.role === 'super_admin';
  const roleVal = el.newUserRole.value;
  el.newUserCredits.disabled = roleVal === 'super_admin';

  if (isSuper && roleVal === 'staff') {
    const admins = state.usersCache.filter((u) => u.role === 'admin');
    el.newParentAdmin.innerHTML =
      `<option value="">Under Super Admin</option>` +
      admins.map((a) => `<option value="${escapeHtml(a.username)}">Under @${escapeHtml(a.username)} (${escapeHtml(a.effectiveCompanyName)})</option>`).join('');
    el.newParentAdmin.classList.remove('hidden');
  } else {
    el.newParentAdmin.classList.add('hidden');
  }
}

async function loadUsersList() {
  const res = await apiFetch('/api/users');
  const data = await res.json();
  state.usersCache = data.users || [];
  configureUsersModalForRole();

  const isSuper = state.user && state.user.role === 'super_admin';
  if (state.usersCache.length === 0) {
    el.usersList.innerHTML = `<div class="empty-state">No accounts created yet.</div>`;
    return;
  }

  el.usersList.innerHTML = state.usersCache
    .map((u) => {
      const isSelf = state.user && u.username === state.user.username;
      const roleClass = u.role === 'super_admin' ? 'connected' : u.role === 'admin' ? 'waiting' : 'ended';
      const tokenText = u.role === 'super_admin' ? 'Unlimited' : `${u.credits} tokens`;
      const activeBadge = u.active ? '' : '<span class="pill" style="background:#fee2e2;color:#991b1b;">Suspended</span>';
      const logoThumb = u.effectiveLogoDataUrl
        ? `<img src="${u.effectiveLogoDataUrl}" alt="logo" class="user-mini-logo" />`
        : '';
      const parentInfo = u.parentAdmin ? ` · under @${escapeHtml(u.parentAdmin)}` : '';
      const companyTag = u.effectiveCompanyName ? ` · ${escapeHtml(u.effectiveCompanyName)}` : '';

      return `
        <div class="user-row">
          <div>
            ${logoThumb}<strong>${escapeHtml(u.displayName || u.username)}</strong>
            <span class="hint">(@${escapeHtml(u.username)}${companyTag}${parentInfo})</span>
            <span class="pill ${roleClass}">${escapeHtml(roleLabel(u.role))}</span>
            <span class="pill ${u.credits === 0 ? 'ended' : 'connected'}">${escapeHtml(tokenText)}</span>
            ${activeBadge}
          </div>
          <div class="user-row-actions">
            ${
              u.role !== 'super_admin'
                ? `<button class="btn btn-primary btn-sm" onclick="openRechargeModal('${escapeHtml(u.username)}', '${escapeHtml(u.displayName || u.username)}', ${Number(u.credits || 0)})">Tokens +/-</button>`
                : ''
            }
            ${
              isSuper
                ? `<button class="btn btn-ghost btn-sm" onclick="openBrandingModal('${escapeHtml(u.username)}')">Logo &amp; Name</button>`
                : ''
            }
            ${
              isSelf
                ? '<span class="hint">You</span>'
                : `<button class="btn btn-ghost btn-sm" onclick="resetUserPassword('${escapeHtml(u.username)}')">Reset Pass</button>
                   <button class="btn btn-ghost btn-sm" onclick="toggleUserActive('${escapeHtml(u.username)}', ${!u.active})">${u.active ? 'Suspend' : 'Activate'}</button>
                   <button class="btn btn-danger-outline btn-sm" onclick="removeStaffUser('${escapeHtml(u.username)}')">Delete</button>`
            }
          </div>
        </div>
      `;
    })
    .join('');
}

async function loadCreditLedger() {
  const res = await apiFetch('/api/credits/ledger');
  const data = await res.json();
  const entries = data.entries || [];
  el.ledgerList.innerHTML = entries.length
    ? entries
        .map((e) => {
          const isPos = e.delta > 0;
          const timeStr = new Date(e.timestamp).toLocaleString();
          return `
            <div class="ledger-row">
              <div>
                <strong>@${escapeHtml(e.username)}</strong> · ${escapeHtml(e.reason)}
                <div class="hint">${escapeHtml(timeStr)} · by @${escapeHtml(e.by)}</div>
              </div>
              <div style="text-align:right;">
                <div class="${isPos ? 'delta-pos' : 'delta-neg'}">${isPos ? '+' : ''}${e.delta}</div>
                <div class="hint">Bal: ${e.balanceAfter}</div>
              </div>
            </div>
          `;
        })
        .join('')
    : '<div class="empty-state">No token transactions yet.</div>';
}

// Resize uploaded image nicely in browser to PNG/WebP data URL (<300 KB)
el.brandingLogoFile.onchange = () => {
  const file = el.brandingLogoFile.files && el.brandingLogoFile.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 256;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/png');
      state.pendingLogoDataUrl = dataUrl;
      el.brandingPreviewImg.src = dataUrl;
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
};

document.getElementById('btnClearBrandingLogo').onclick = () => {
  state.pendingLogoDataUrl = '';
  el.brandingLogoFile.value = '';
  el.brandingPreviewImg.src = '/panel/assets/logo-icon.png';
};

document.getElementById('btnOpenNewModal').onclick = () => {
  el.createCodeError.classList.add('hidden');
  if (state.user && state.user.role !== 'super_admin') {
    const credits = Number(state.user.credits || 0);
    el.createCodeCreditNote.textContent = `1 code = 1 token · Your available balance: ${credits} tokens`;
    el.createCodeCreditNote.classList.remove('hidden');
    if (credits < 1) {
      el.createCodeError.textContent = 'You have 0 tokens left. Contact your Admin or Super Admin to add tokens.';
      el.createCodeError.classList.remove('hidden');
      el.btnCreateCodeSubmit.disabled = true;
    } else {
      el.btnCreateCodeSubmit.disabled = false;
    }
  } else {
    el.createCodeCreditNote.classList.add('hidden');
    el.btnCreateCodeSubmit.disabled = false;
  }
  el.createModal.classList.remove('hidden');
  el.customerName.focus();
};

document.getElementById('btnCloseModal').onclick = () => el.createModal.classList.add('hidden');
document.getElementById('btnCancelModal').onclick = () => el.createModal.classList.add('hidden');
document.getElementById('btnCloseLogModal').onclick = () => el.logModal.classList.add('hidden');

document.getElementById('btnAccountMenu').onclick = () => {
  el.passwordError.classList.add('hidden');
  el.accountModal.classList.remove('hidden');
};
document.getElementById('btnCloseAccountModal').onclick = () => el.accountModal.classList.add('hidden');
document.getElementById('btnCancelAccountModal').onclick = () => el.accountModal.classList.add('hidden');

el.btnManageUsers.onclick = () => {
  el.usersError.classList.add('hidden');
  el.usersModal.classList.remove('hidden');
  loadUsersList();
};
document.getElementById('btnCloseUsersModal').onclick = () => el.usersModal.classList.add('hidden');

document.getElementById('btnCloseRechargeModal').onclick = () => el.rechargeModal.classList.add('hidden');
document.getElementById('btnCancelRechargeModal').onclick = () => el.rechargeModal.classList.add('hidden');

async function loadSessionHistory() {
  const res = await apiFetch('/api/sessions/history?limit=150');
  const data = await res.json();
  const entries = data.entries || [];
  el.historyList.innerHTML = entries.length
    ? entries
        .map((e) => {
          const dt = new Date(e.endedAt || e.createdAt).toLocaleString();
          const sigText =
            e.signalDbm !== null && e.signalDbm !== undefined ? ` · ${e.signalDbm} dBm (${e.signalQuality || ''})` : '';
          return `
            <div class="history-row">
              <div>
                <strong>${escapeHtml(e.customerName || 'Customer')}</strong>
                ${e.customerId ? `<span class="badge-muted">${escapeHtml(e.customerId)}</span>` : ''}
                <span class="code-chip">${formatCode(String(e.code || '000000'))}</span>
                <span class="pill ${e.status === 'ended' ? 'ended' : 'waiting'}">${escapeHtml(e.status || 'ended')}</span>
                <div class="history-meta">${escapeHtml(dt)} · by @${escapeHtml(e.createdBy || 'staff')} · ${escapeHtml(e.routerIp || '-')}${escapeHtml(sigText)} · ${escapeHtml(e.endReason || 'Completed')}</div>
              </div>
              <div style="text-align:right;">
                <div>${formatBytes(e.bytesUsed || 0)}</div>
                <div class="hint">${e.durationSec || 0}s</div>
              </div>
            </div>
          `;
        })
        .join('')
    : '<div class="empty-state">No completed session history yet.</div>';
}

document.getElementById('btnCloseBrandingModal').onclick = () => el.brandingModal.classList.add('hidden');
document.getElementById('btnCancelBrandingModal').onclick = () => el.brandingModal.classList.add('hidden');

el.btnSessionHistory.onclick = () => {
  el.historyModal.classList.remove('hidden');
  loadSessionHistory();
};
document.getElementById('btnCloseHistoryModal').onclick = () => el.historyModal.classList.add('hidden');
document.getElementById('btnExportHistoryCsv').onclick = () => {
  window.location.href = '/api/sessions/history.csv?limit=500';
};

el.btnNoticeBanner.onclick = () => {
  el.noticeError.classList.add('hidden');
  el.noticeBannerInput.value =
    (state.user && (state.user.noticeBanner || (state.user.effectiveBranding && state.user.effectiveBranding.noticeBanner))) || '';
  el.noticeModal.classList.remove('hidden');
};
document.getElementById('btnCloseNoticeModal').onclick = () => el.noticeModal.classList.add('hidden');
document.getElementById('btnCancelNoticeModal').onclick = () => el.noticeModal.classList.add('hidden');
document.getElementById('btnClearNoticeText').onclick = () => {
  el.noticeBannerInput.value = '';
};

document.getElementById('btnClosePhotoModal').onclick = () => el.photoModal.classList.add('hidden');

document.getElementById('btnCreditLedger').onclick = () => {
  el.ledgerModal.classList.remove('hidden');
  loadCreditLedger();
};
document.getElementById('btnCloseLedgerModal').onclick = () => el.ledgerModal.classList.add('hidden');

el.newUserRole.onchange = syncCreateFormControls;

document.getElementById('btnLogout').onclick = async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.replace('/panel/login.html');
};

el.createSessionForm.onsubmit = async (e) => {
  e.preventDefault();
  el.createCodeError.classList.add('hidden');
  const res = await apiFetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: el.customerName.value.trim(),
      customerId: el.customerId.value.trim(),
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    el.createCodeError.textContent = data.error || 'Could not generate code';
    el.createCodeError.classList.remove('hidden');
    return;
  }
  el.createSessionForm.reset();
  el.createModal.classList.add('hidden');
  showToast(`Generated code: ${formatCode(data.code)}`);
};

el.changePasswordForm.onsubmit = async (e) => {
  e.preventDefault();
  el.passwordError.classList.add('hidden');
  const res = await apiFetch('/api/auth/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      currentPassword: document.getElementById('curPassword').value,
      newPassword: document.getElementById('newPassword').value,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    el.passwordError.textContent = data.error || 'Failed to update password';
    el.passwordError.classList.remove('hidden');
    return;
  }
  el.changePasswordForm.reset();
  el.accountModal.classList.add('hidden');
  showToast('Password updated');
};

el.createUserForm.onsubmit = async (e) => {
  e.preventDefault();
  el.usersError.classList.add('hidden');
  const res = await apiFetch('/api/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: document.getElementById('newUsername').value.trim(),
      displayName: document.getElementById('newDisplayName').value.trim(),
      companyName: el.newCompanyName.value.trim(),
      password: document.getElementById('newUserPass').value,
      role: el.newUserRole.value,
      parentAdmin: el.newParentAdmin.value,
      credits: Number(el.newUserCredits.value || 0),
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    el.usersError.textContent = data.error || 'Could not create account';
    el.usersError.classList.remove('hidden');
    return;
  }
  el.createUserForm.reset();
  el.newUserCredits.value = '10';
  showToast(`Created @${data.user.username}`);
  loadUsersList();
};

el.rechargeForm.onsubmit = async (e) => {
  e.preventDefault();
  el.rechargeError.classList.add('hidden');
  const username = el.rechargeUsername.value;
  const amount = Number(el.rechargeAmount.value);
  const reason = el.rechargeReason.value.trim();

  const res = await apiFetch(`/api/users/${encodeURIComponent(username)}/credits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount, reason }),
  });
  const data = await res.json();
  if (!res.ok) {
    el.rechargeError.textContent = data.error || 'Failed to adjust tokens';
    el.rechargeError.classList.remove('hidden');
    return;
  }
  el.rechargeModal.classList.add('hidden');
  showToast(`@${username}: balance now ${data.user.credits} tokens`);
  loadUsersList();
};

el.brandingForm.onsubmit = async (e) => {
  e.preventDefault();
  el.brandingError.classList.add('hidden');
  const username = el.brandingUsername.value;
  const payload = {
    companyName: el.brandingCompanyName.value.trim(),
    supportPhone: el.brandingSupportPhone.value.trim(),
    supportWhatsapp: el.brandingSupportWhatsapp.value.trim(),
    speedtestUrl: el.brandingSpeedtestUrl.value.trim(),
    selfcareUrl: el.brandingSelfcareUrl.value.trim(),
    plansUrl: el.brandingPlansUrl.value.trim(),
    tvOttUrl: el.brandingTvOttUrl.value.trim(),
    noticeBanner: el.brandingNoticeBanner.value.trim(),
  };
  if (state.pendingLogoDataUrl !== undefined) {
    payload.logoDataUrl = state.pendingLogoDataUrl;
  }

  const res = await apiFetch(`/api/users/${encodeURIComponent(username)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) {
    el.brandingError.textContent = data.error || 'Failed to save branding';
    el.brandingError.classList.remove('hidden');
    return;
  }
  el.brandingModal.classList.add('hidden');
  showToast(`Updated branding for @${username}`);
  loadUsersList();
};

el.noticeForm.onsubmit = async (e) => {
  e.preventDefault();
  el.noticeError.classList.add('hidden');
  const noticeBanner = el.noticeBannerInput.value.trim();
  const res = await apiFetch('/api/branding/notice', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ noticeBanner }),
  });
  const data = await res.json();
  if (!res.ok) {
    el.noticeError.textContent = data.error || 'Failed to update notice';
    el.noticeError.classList.remove('hidden');
    return;
  }
  if (data.user) {
    state.user = data.user;
    renderUserHeader();
  }
  el.noticeModal.classList.add('hidden');
  showToast(noticeBanner ? 'Notice banner updated' : 'Notice banner cleared');
};

async function init() {
  try {
    const res = await apiFetch('/api/auth/me');
    const data = await res.json();
    state.user = data.user;
    renderUserHeader();
    connectPanelSocket();
  } catch {
    // Redirected to login
  }
}

init();
