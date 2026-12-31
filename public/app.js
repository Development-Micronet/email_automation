const state = {
  view: 'dashboard',
  templates: [],
  templateAttachments: [],
  accounts: [],
  contacts: [],
  recentActivity: [],
  campaigns: [],
  selectedCampaignId: null,
  campaignDetail: null,
  detailFilter: 'all',
  detailSearch: '',
  selectedContactIds: new Set(),
  pickerSelectedIds: new Set(),
  composeStep: 1,
  composeFurthest: 1,
  composePreviewSeq: 0,
  composeRecipients: [],
  composeAttachments: [],
  mailAttachments: [],
  pickerForMail: false,
  lastComposeTemplateId: null,
  lastTplFocus: 'editor',
  settings: null,
  pollTimer: null,
  user: null,
  appStarted: false,
  lastOpenTracking: null
};

// What each role can open. "compose" is the Campaign tab.
const ROLE_VIEWS = {
  admin: ['overview', 'users', 'reports', 'settings', 'profile'],
  user: ['mail', 'compose', 'dashboard', 'campaigns', 'replies', 'templates', 'contacts', 'profile']
};
const homeView = () => (state.user.role === 'admin' ? 'overview' : 'dashboard');
const canOpen = (view) => ROLE_VIEWS[state.user.role].includes(view);
// Sending to many people needs a permission. Without it the Campaign tab says how to get it.
const canSendToMany = () => state.user.role === 'user' && Boolean(state.user.can_send_bulk);

const VIEW_META = {
  overview: ['Dashboard', 'What all your users are sending, and who writes back.'],
  users: ['Users', 'Add people and choose which email accounts they can send from.'],
  reports: ['Reports', 'See each user’s campaigns, emails and replies.'],
  profile: ['Profile', 'Your details and what you have access to.'],
  dashboard: ['Home', 'See who opened and replied to your emails.'],
  templates: ['Email Templates', 'Write an email once and reuse it. Details like {{name}} are filled in for each person.'],
  compose: ['Campaign', 'Send one email to many people, step by step.'],
  mail: ['Mail', 'Write to one person.'],
  campaigns: ['Sent & Results', 'See what was sent, who opened it, and who replied.'],
  replies: ['Replies', 'Every reply from the people you emailed.'],
  contacts: ['Contacts', 'Keep your people in one place so you can email them again later.'],
  settings: ['Settings', 'Connect email accounts and turn on open tracking.']
};

async function api(url, options = {}) {
  const { headers: customHeaders, ...rest } = options;
  const res = await fetch(url, {
    ...rest,
    headers: { 'Content-Type': 'application/json', ...(customHeaders || {}) }
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.code === 'AUTH_REQUIRED') {
    showAuthScreen('login', 'Your session ended. Please sign in again.');
    throw new Error(data.error);
  }
  if (!res.ok) throw new Error(data.error || data.message || `Request failed (${res.status})`);
  return data;
}

// ---------------- Plain-language labels ----------------
const STATUS_LABELS = {
  queued: 'Waiting to send',
  sending: 'Sending…',
  sent: 'Sent',
  replied: 'Replied',
  failed: 'Couldn’t send',
  draft: 'Not started',
  running: 'Sending now',
  paused: 'Paused',
  completed: 'Finished',
  cancelled: 'Stopped'
};
function statusLabel(status) {
  return STATUS_LABELS[status] || status;
}
function statusBadge(status) {
  return `<span class="status-badge status-${escapeHtml(status)}">${escapeHtml(statusLabel(status))}</span>`;
}
function percent(n, d) {
  return d > 0 ? Math.round((n / d) * 100) : 0;
}
function timeAgo(iso) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return '';
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

// ---------------- Confirm dialog (replaces browser popups) ----------------
function confirmDialog({ title = 'Are you sure?', body = '', confirmText = 'Yes, continue', danger = false } = {}) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById('modal-backdrop');
    const okBtn = document.getElementById('modal-confirm');
    const cancelBtn = document.getElementById('modal-cancel');
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = body;
    okBtn.textContent = confirmText;
    okBtn.className = `btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`;
    backdrop.classList.remove('hidden');
    okBtn.focus();

    const finish = (result) => {
      backdrop.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onBackdrop = (e) => { if (e.target === backdrop) finish(false); };
    const onKey = (e) => { if (e.key === 'Escape') finish(false); };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
  });
}

// ---------------- CSV downloads ----------------
// Every download asks first which columns to put in the file. The last choice is remembered in this browser.
const exportBoxes = () => [...document.querySelectorAll('#export-columns input')];
const closeExportWindow = () => document.getElementById('export-window').classList.add('hidden');

function showExportError(text) {
  const el = document.getElementById('export-error');
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}

function updateExportChoice() {
  const boxes = exportBoxes();
  const ticked = boxes.filter((box) => box.checked).length;
  const all = document.getElementById('export-all');
  all.checked = ticked === boxes.length;
  all.indeterminate = ticked > 0 && ticked < boxes.length;
  document.getElementById('export-count').textContent = `${ticked} of ${boxes.length}`;
  document.getElementById('export-download').disabled = !ticked;
}

async function openExportWindow(button) {
  const { export: name, url } = button.dataset;
  if (!url) return;
  let columns;
  try {
    columns = (await api('/api/export-columns'))[name];
    if (!columns) throw new Error('MailPulse was updated. Stop it and start it again, then refresh this page.');
  } catch (err) {
    return toast(err.message, 'error');
  }
  let last = [];
  try {
    last = JSON.parse(localStorage.getItem(`mailpulse_columns_${name}`)) || [];
  } catch {
    // storage can be blocked: start with everything ticked
  }
  const known = columns.some(({ key }) => last.includes(key));
  document.getElementById('export-columns').innerHTML = columns
    .map(({ key, title }) => `<label class="check-row"><input type="checkbox" value="${key}" ${!known || last.includes(key) ? 'checked' : ''} /> ${escapeHtml(title)}</label>`)
    .join('');
  Object.assign(document.getElementById('export-form').dataset, { name, url });
  showExportError('');
  updateExportChoice();
  document.getElementById('export-window').classList.remove('hidden');
  document.getElementById('export-all').focus();
}

async function downloadExport() {
  showExportError('');
  const { name, url } = document.getElementById('export-form').dataset;
  const columns = exportBoxes().filter((box) => box.checked).map((box) => box.value);
  try {
    const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}columns=${columns.join(',')}`);
    if (!res.ok || !res.headers.get('content-type')?.includes('csv')) throw new Error((await res.json().catch(() => ({}))).error || 'The file could not be made. Please try again.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await res.blob());
    link.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'report.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  } catch (err) {
    return showExportError(err.message);
  }
  try {
    localStorage.setItem(`mailpulse_columns_${name}`, JSON.stringify(columns));
  } catch {
    // storage can be blocked: the choice is just not remembered
  }
  closeExportWindow();
}

function bindExportEvents() {
  document.addEventListener('click', (e) => {
    const button = e.target.closest('[data-export]');
    if (button) openExportWindow(button);
  });
  document.getElementById('export-all').addEventListener('change', (e) => {
    for (const box of exportBoxes()) box.checked = e.target.checked;
    updateExportChoice();
  });
  document.getElementById('export-columns').addEventListener('change', updateExportChoice);
  document.getElementById('export-cancel').addEventListener('click', closeExportWindow);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeExportWindow();
  });
  document.getElementById('export-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const button = document.getElementById('export-download');
    if (!button.disabled) withBusy(button, 'Preparing…', downloadExport);
  });
}

// Runs an async action while the button is disabled, so double-clicks can't send twice.
async function withBusy(btn, label, fn) {
  if (!btn) return fn();
  const original = btn.innerHTML;
  btn.disabled = true;
  if (label) btn.textContent = label;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

// ---------------- Sign in / sign out ----------------
function showAuthScreen(mode, message = '') {
  closeTemplateWindow();
  document.getElementById('user-window').classList.add('hidden');
  closeContactWindow();
  closeGmailWindow();
  closeAccountWindow();
  closeExportWindow();
  state.user = null;
  document.getElementById('thread-drawer-backdrop').classList.add('hidden');
  document.getElementById('modal-backdrop').classList.add('hidden');
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('auth-screen').classList.remove('hidden');
  document.getElementById('auth-loading').classList.add('hidden');
  document.getElementById('login-form').classList.toggle('hidden', mode !== 'login');
  document.getElementById('setup-form').classList.toggle('hidden', mode !== 'setup');
  const errEl = document.getElementById(mode === 'login' ? 'login-error' : 'setup-error');
  errEl.textContent = message;
  errEl.classList.toggle('hidden', !message);
  setTimeout(() => document.getElementById(mode === 'login' ? 'login-email' : 'setup-name').focus(), 50);
}

// Reloads on the home page, so nothing from the previous person is left behind.
function startFresh() {
  try {
    localStorage.removeItem('mailpulse_view');
  } catch {
    // storage can be blocked
  }
  window.location.assign('/');
}

function showApp(user) {
  if (state.lastUserId && state.lastUserId !== user.id) return startFresh();
  state.lastUserId = user.id;
  state.user = user;
  document.getElementById('auth-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');
  document.getElementById('user-name').textContent = user.name || user.email;
  document.getElementById('user-role').textContent = user.role === 'admin' ? 'Administrator' : 'User';
  document.getElementById('user-avatar').textContent = (user.name || user.email || '?').trim().charAt(0).toUpperCase();
  document.querySelectorAll('.nav-item').forEach((n) => {
    // Administrators open their profile by clicking their name.
    const inMenu = canOpen(n.dataset.view) && !(n.dataset.view === 'profile' && user.role === 'admin');
    n.classList.toggle('hidden', !inMenu);
  });
  document.getElementById('user-statusbar').classList.toggle('hidden', user.role === 'admin');
  document.body.classList.toggle('no-bulk', !canSendToMany());
  if (!state.appStarted) {
    state.appStarted = true;
    initApp();
  } else {
    setView(state.view);
  }
}

async function bootAuth() {
  try {
    const res = await fetch('/api/session/status');
    const data = await res.json();
    if (data.user) return showApp(data.user);
    showAuthScreen(data.setupRequired ? 'setup' : 'login');
  } catch {
    document.getElementById('auth-loading').textContent =
      'Can’t reach MailPulse right now. Please check that it is running and refresh this page.';
  }
}

async function submitAuthForm(e, endpoint, payload, errId, btnId, busyLabel) {
  e.preventDefault();
  const errEl = document.getElementById(errId);
  errEl.classList.add('hidden');
  const btn = document.getElementById(btnId);
  await withBusy(btn, busyLabel, async () => {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload())
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      document.getElementById('login-password').value = '';
      document.getElementById('setup-password').value = '';
      showApp(data.user);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });
}

function bindAuthEvents() {
  document.getElementById('login-form').addEventListener('submit', (e) =>
    submitAuthForm(
      e,
      '/api/session/login',
      () => ({
        email: document.getElementById('login-email').value,
        password: document.getElementById('login-password').value,
        remember: document.getElementById('login-remember').checked
      }),
      'login-error',
      'login-submit',
      'Signing in…'
    )
  );
  document.getElementById('setup-form').addEventListener('submit', (e) =>
    submitAuthForm(
      e,
      '/api/session/setup',
      () => ({
        name: document.getElementById('setup-name').value,
        email: document.getElementById('setup-email').value,
        password: document.getElementById('setup-password').value
      }),
      'setup-error',
      'setup-submit',
      'Creating account…'
    )
  );
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    });
  });
  document.getElementById('btn-logout').addEventListener('click', async () => {
    try {
      await fetch('/api/session/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    } finally {
      startFresh();
    }
  });
}

function toast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function updateUrlView(viewName, campaignId = null) {
  try {
    localStorage.setItem('mailpulse_view', viewName);
    const url = new URL(window.location.href);
    url.search = '';
    url.searchParams.set('view', viewName);
    if (viewName === 'campaigns' && campaignId) {
      url.searchParams.set('campaign', String(campaignId));
    }
    window.history.replaceState({}, '', url.pathname + url.search);
  } catch {
    // ignore history/storage errors
  }
}

function setView(viewName) {
  if (!canOpen(viewName)) viewName = homeView();
  state.view = viewName;
  updateUrlView(viewName, viewName === 'campaigns' ? state.selectedCampaignId : null);

  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  const viewEl = document.getElementById(`view-${viewName}`);
  if (viewEl) {
    viewEl.classList.remove('entering');
    void viewEl.offsetWidth; // restart the entrance animation
    viewEl.classList.add('active', 'entering');
  }

  document.querySelectorAll('.nav-item').forEach((n) => {
    n.classList.toggle('active', n.dataset.view === viewName);
  });

  const [title, sub] = VIEW_META[viewName] || ['MailPulse', ''];
  document.getElementById('page-title').textContent = title;
  document.getElementById('page-subtitle').textContent = sub;
  document.getElementById('btn-new-template-top').classList.toggle('hidden', viewName !== 'templates');

  document.getElementById('btn-new-user').classList.toggle('hidden', viewName !== 'users');
  document.getElementById('btn-new-contact').classList.toggle('hidden', viewName !== 'contacts');

  if (viewName === 'overview') loadOverview();
  if (viewName === 'users') loadUsers();
  if (viewName === 'reports') loadReports();
  if (viewName === 'profile') loadProfile();
  if (viewName === 'dashboard') loadDashboard();
  if (viewName === 'templates') loadTemplates();
  if (viewName === 'compose') loadComposeData();
  if (viewName === 'mail') loadMail();
  if (viewName === 'campaigns') loadCampaigns();
  if (viewName === 'replies') loadReplies();
  if (viewName === 'contacts') loadContacts();
  if (viewName === 'settings') loadSettings();
}

// ---------------- Dashboard ----------------
async function loadDashboard() {
  const data = await api('/api/dashboard');
  const { kpis } = data;

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const tracking = Boolean(data.openTracking?.enabled);
  const setText = (id, text) => { document.getElementById(id).textContent = text; };
  const setRate = (id, rate, show) => {
    setText(id, `${rate}%`);
    document.getElementById(id).classList.toggle('hidden', !show);
  };
  setText('kpi-sent', kpis.totalSent);
  setText('kpi-campaigns-meta', plural(kpis.totalCampaigns, 'campaign', 'campaigns'));
  setText('kpi-opened', kpis.totalOpened);
  setText('kpi-open-meta', tracking ? 'People who opened' : 'Tracking is off');
  setRate('kpi-open-rate', kpis.openRate, tracking && kpis.totalSent > 0);
  setText('kpi-replied', kpis.totalReplied);
  setText('kpi-unread-meta', plural(kpis.unreadReplies, 'new reply', 'new replies'));
  setRate('kpi-reply-rate', kpis.replyRate, kpis.totalSent > 0);
  setText('kpi-contacts', kpis.totalContacts);
  setText('kpi-contacts-meta', 'Saved people');

  state.lastOpenTracking = Boolean(data.openTracking?.enabled);
  updateSidebarStatus(data);
  renderActivityChart(data.timeline || []);
  renderInsights(kpis, tracking);
  renderResultBars(kpis, tracking);
  renderDashboardCampaigns(data.campaigns || []);
  renderOnboarding(data);
  loadRecentActivity(data.recentReplies || []);
}

// Short cards for things worth acting on, most urgent first.
function renderInsights(kpis, tracking) {
  const openedNoReply = Math.max(0, kpis.totalOpened - kpis.totalReplied);
  const people = (n) => (n === 1 ? '1 person' : `${n} people`);
  const cards = [];
  if (kpis.unreadReplies > 0) {
    cards.push(['good', `You have ${kpis.unreadReplies} new ${kpis.unreadReplies === 1 ? 'reply' : 'replies'} to read.`, 'replies', 'Read replies']);
  }
  if (kpis.totalFailed > 0) {
    cards.push(['bad', `${kpis.totalFailed} ${kpis.totalFailed === 1 ? 'email' : 'emails'} couldn’t be sent.`, 'campaigns', 'See results']);
  }
  if (tracking && openedNoReply > 0) {
    cards.push(['warn', `${people(openedNoReply)} opened your email but ${openedNoReply === 1 ? 'hasn’t' : 'haven’t'} replied. A good time to follow up.`, 'campaigns', 'See who']);
  }
  if (kpis.totalQueued > 0) {
    cards.push(['info', `${kpis.totalQueued} ${kpis.totalQueued === 1 ? 'email is' : 'emails are'} waiting to be sent.`, 'campaigns', 'See progress']);
  }
  if (!cards.length) {
    const next = canSendToMany() ? ['compose', 'Start a campaign'] : ['mail', 'Write a mail'];
    cards.push(kpis.totalSent > 0
      ? ['good', 'You’re all caught up. Nothing needs your attention.', ...next]
      : ['info', 'Nothing sent yet. Send your first email to see results here.', ...next]);
  }
  document.getElementById('dashboard-insights').innerHTML = cards
    .map(([tone, text, view, cta]) => `
      <div class="insight insight-${tone}">
        <p>${text}</p>
        <button type="button" onclick="setView('${view}')">${cta}</button>
      </div>`)
    .join('');
}

function renderResultBars(kpis, tracking) {
  const sent = kpis.totalSent;
  const replied = Math.min(kpis.totalReplied, sent);
  const openedOnly = Math.max(0, Math.min(kpis.totalOpened, sent) - replied);
  const rows = tracking
    ? [['Replied', replied, 'reply'], ['Opened, no reply yet', openedOnly, 'open'], ['Not opened yet', sent - replied - openedOnly, 'rest']]
    : [['Replied', replied, 'reply'], ['No reply yet', sent - replied, 'rest']];
  rows.push(['Couldn’t send', kpis.totalFailed, 'failed']);
  const total = sent + kpis.totalFailed;
  document.getElementById('dashboard-results').innerHTML = rows
    .map(([label, n, tone]) => `
      <div>
        <div class="result-label"><span>${label}</span><strong>${n}</strong></div>
        <div class="result-track"><span class="result-fill result-${tone}" style="width:${total ? (n / total) * 100 : 0}%"></span></div>
      </div>`)
    .join('');
}

async function loadRecentActivity(replies) {
  let opens = [];
  try {
    opens = await api('/api/opens/recent');
  } catch {
    // non-critical: still show replies
  }
  state.recentActivity = [
    ...replies.map((r) => {
      const bounce = isBounceRow(r);
      return {
        id: r.recipient_id,
        name: bounce ? r.recipient_name || r.from_email : r.from_name || r.recipient_name || r.from_email,
        text: `${bounce ? 'Not delivered' : r.is_read ? 'Replied' : 'New reply'} · ${r.snippet || r.subject}`,
        campaign: r.campaign_name,
        tone: bounce ? 'failed' : 'reply',
        at: r.received_at
      };
    }),
    ...opens.map((o) => ({
      id: o.recipient_id,
      name: o.name || o.email,
      text: `Opened ${o.open_count} ${o.open_count === 1 ? 'time' : 'times'} · ${o.campaign_name}`,
      campaign: o.campaign_name,
      tone: 'open',
      at: o.last_opened_at
    }))
  ].sort((a, b) => new Date(b.at) - new Date(a.at));
  renderRecentActivity();
}

function renderRecentActivity() {
  const el = document.getElementById('dashboard-activity-list');
  const q = document.getElementById('activity-search').value.trim().toLowerCase();
  const all = state.recentActivity;
  const rows = all.filter((r) => !q || `${r.name} ${r.text} ${r.campaign}`.toLowerCase().includes(q));
  if (!rows.length) {
    el.innerHTML = `<div class="empty-note">${all.length ? 'Nothing matches your search.' : 'No activity yet. Replies and opens will show up here after you send emails.'}</div>`;
    return;
  }
  el.innerHTML = rows
    .map((r) => `
      <button type="button" class="activity-item" onclick="openThreadDrawer(${r.id})">
        <span class="activity-avatar" aria-hidden="true">${escapeHtml([...r.name][0] || '?').toUpperCase()}<i class="activity-dot result-${r.tone}"></i></span>
        <span class="activity-text">
          <span class="activity-top"><strong>${escapeHtml(r.name)}</strong><span class="muted">${timeAgo(r.at)}</span></span>
          <span class="activity-detail">${escapeHtml(r.text)}</span>
        </span>
      </button>`)
    .join('');
}

function renderOnboarding(data) {
  const card = document.getElementById('onboarding-card');
  const k = data.kpis;
  const steps = [
    { done: (data.accountCount || 0) > 0, title: 'Get an email account to send from', text: 'Your administrator chooses which ones you can use.', view: 'profile', cta: 'See yours' },
    { done: k.totalTemplates > 0, title: 'Choose or write an email', text: 'We added three examples you can edit.', view: 'templates', cta: 'Open templates' },
    { done: k.totalContacts > 0 || k.totalRecipients > 0, title: 'Add the people you want to email', text: 'Type them in or upload a CSV file.', view: 'contacts', cta: 'Add people' },
    { done: k.totalCampaigns > 0, title: 'Send your first email', text: 'Write to one person from the Mail page.', view: 'mail', cta: 'Start' }
  ];
  const allDone = steps.every((st) => st.done);
  card.classList.toggle('hidden', allDone);
  if (allDone) return;
  const firstOpen = steps.findIndex((st) => !st.done);
  document.getElementById('onboarding-steps').innerHTML = steps
    .map((st, i) => `
      <li class="step ${st.done ? 'done' : ''} ${i === firstOpen ? 'current' : ''}">
        <span class="step-mark">${st.done ? '✓' : i + 1}</span>
        <div class="step-text"><strong>${st.title}</strong><div class="muted">${st.text}</div></div>
        ${st.done ? '' : `<button class="btn ${i === firstOpen ? 'btn-primary' : 'btn-secondary'} btn-sm" onclick="setView('${st.view}')">${st.cta}</button>`}
      </li>`)
    .join('');
}

function updateSidebarStatus(info) {
  const badge = document.getElementById('nav-unread-badge');
  const unread = info.kpis?.unreadReplies ?? 0;
  badge.textContent = unread;
  badge.classList.toggle('hidden', unread === 0);

  const pill = document.getElementById('connection-pill');
  const label = document.getElementById('connection-label');
  const mode = info.providerMode || state.settings?.provider_mode || 'demo';
  const email = info.gmailUser || state.settings?.gmail_user || '';

  pill.classList.toggle('demo', mode === 'demo' || mode === 'none');
  if (mode === 'none') label.textContent = 'No email account yet';
  else if (mode === 'demo') label.textContent = 'Practice mode (no real emails)';
  else if (mode === 'app_password') label.textContent = `Sending as ${email || 'not set'}`;
  else if (mode === 'smtp_pop3') label.textContent = `Sending as ${email || 'not set'}`;
  else if (mode === 'outlook_oauth2') label.textContent = `Sending as ${email || 'not linked'}`;
  else label.textContent = `Sending as ${email || 'not linked'}`;

  if (info.lastReplySyncAt) {
    document.getElementById('last-sync-label').textContent = `Replies checked ${fmtDate(info.lastReplySyncAt)}`;
  }
}

function renderActivityChart(timeline, containerId = 'activity-chart') {
  const container = document.getElementById(containerId);
  if (!timeline.length) {
    container.innerHTML = '<div class="empty-note">No activity yet.</div>';
    return;
  }

  const width = Math.max(320, container.clientWidth);
  const height = 220;
  const padL = 32;
  const padB = 26;
  const padT = 14;
  const plotH = height - padT - padB;
  const plotW = width - padL - 12;
  const maxVal = Math.max(4, ...timeline.map((d) => Math.max(d.sent, d.replies)));
  const groupW = plotW / timeline.length;

  let bars = '';
  let labels = '';
  timeline.forEach((d, idx) => {
    const x = padL + idx * groupW;
    const barW = Math.min(22, Math.max(6, groupW * 0.34));
    const barX = x + (groupW - barW * 2 - 2) / 2;
    const sentH = (d.sent / maxVal) * plotH;
    const repH = (d.replies / maxVal) * plotH;

    bars += `<rect x="${barX}" y="${padT + plotH - sentH}" width="${barW}" height="${sentH}" rx="3" fill="#2146C7"><title>${d.date}: ${d.sent} sent</title></rect>`;
    bars += `<rect x="${barX + barW + 2}" y="${padT + plotH - repH}" width="${barW}" height="${repH}" rx="3" fill="#1E9E73"><title>${d.date}: ${d.replies} replies</title></rect>`;

    if (idx % 2 === 0 || idx === timeline.length - 1) {
      labels += `<text x="${x + groupW / 2}" y="${height - 6}" text-anchor="middle" font-size="12" fill="#6b7280">${d.date.slice(5)}</text>`;
    }
  });

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" preserveAspectRatio="none">
      <line x1="${padL}" y1="${padT + plotH}" x2="${width - 8}" y2="${padT + plotH}" stroke="#e5e7eb" />
      <text x="4" y="${padT + 10}" font-size="12" fill="#6b7280">${maxVal}</text>
      <text x="4" y="${padT + plotH}" font-size="12" fill="#6b7280">0</text>
      ${bars}
      ${labels}
    </svg>
  `;
}

function isBounceRow(r) {
  if (r.is_bounce) return true;
  const from = String(r.from_email || '').toLowerCase();
  const subj = String(r.subject || '').toLowerCase();
  return from.startsWith('mailer-daemon@') || subj.includes('delivery status notification (failure)');
}

function renderDashboardCampaigns(campaigns) {
  const tbody = document.getElementById('dashboard-campaigns-body');
  if (!campaigns.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-note">Nothing sent yet.</td></tr>';
    return;
  }
  tbody.innerHTML = campaigns
    .map((c) => {
      return `
      <tr>
        <td><strong>${escapeHtml(c.name)}</strong><div class="muted">${escapeHtml(c.sender_email || c.sender_label || c.provider_mode)}</div></td>
        <td>${escapeHtml(c.template_name || 'Custom')}</td>
        <td>${statusBadge(c.status)}</td>
        <td>${c.sent_count} / ${c.total_recipients}</td>
        <td>${c.opened_count || 0} <span class="muted">(${percent(c.opened_count || 0, c.sent_count)}%)</span></td>
        <td><strong>${c.replied_count}</strong> <span class="muted">(${percent(c.replied_count, c.sent_count)}%)</span></td>
        <td>${fmtDate(c.created_at)}</td>
        <td><button class="btn btn-secondary btn-xs" onclick="openCampaignDetail(${c.id})">View results</button></td>
      </tr>`;
    })
    .join('');
}

function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getAttachmentPreviewBadge(att) {
  const name = String(att.originalName || att.filename || '').toLowerCase();
  const mime = String(att.mimeType || '').toLowerCase();
  const isImage =
    mime.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp|svg|bmp|ico|heic|avif|tiff?)$/.test(name);
  if (isImage) {
    const src = att.previewUrl || (att.filename ? `/api/uploads/${encodeURIComponent(att.filename)}` : '');
    if (src) return `<img src="${escapeHtml(src)}" alt="" class="att-thumb" />`;
    return '🖼️';
  }
  if (mime === 'application/pdf' || name.endsWith('.pdf')) return '📄';
  if (/\.(xlsx?|csv|ods)$/.test(name)) return '📊';
  if (/\.(docx?|rtf|txt|odt)$/.test(name)) return '📝';
  if (/\.(pptx?|odp)$/.test(name)) return '📽️';
  if (/\.(zip|rar|7z|tar|gz)$/.test(name)) return '🗜️';
  if (mime.startsWith('video/') || /\.(mp4|mov|webm|avi)$/.test(name)) return '🎬';
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a)$/.test(name)) return '🎵';
  return '📎';
}

function renderAttachmentChips(containerId, items, removeFnName) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!items.length) {
    el.innerHTML = '<span class="muted">No files attached.</span>';
    return;
  }
  el.innerHTML = items
    .map(
      (att, idx) => `
      <span class="att-chip">
        ${getAttachmentPreviewBadge(att)} ${escapeHtml(att.originalName || att.filename)} <span class="muted">(${formatBytes(att.size || 0)})</span>
        <button type="button" class="att-remove" onclick="${removeFnName}(${idx})" title="Remove">✕</button>
      </span>`
    )
    .join('');
}

async function uploadFilesToServer(fileList) {
  const files = Array.from(fileList || []);
  const uploaded = [];
  for (const file of files) {
    const res = await fetch('/api/uploads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name || 'attachment'),
        'X-Mime-Type': file.type || 'application/octet-stream'
      },
      body: file
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || data.message || `Failed to upload ${file.name}`);
    }
    uploaded.push(data);
  }
  return uploaded;
}

function bindAttachmentDropzone(dropzoneId, inputId, handleFiles) {
  const zone = document.getElementById(dropzoneId);
  const input = document.getElementById(inputId);
  if (!zone || !input) return;

  zone.addEventListener('click', (e) => {
    if (e.target.closest('.att-remove')) return;
    input.click();
  });

  ['dragenter', 'dragover'].forEach((evt) => {
    zone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    zone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove('drag-over');
    });
  });

  zone.addEventListener('drop', async (e) => {
    const files = e.dataTransfer?.files;
    if (files?.length) await handleFiles(files);
  });
}

window.removeTemplateAttachment = function (idx) {
  state.templateAttachments.splice(idx, 1);
  renderAttachmentChips('tpl-attachments-list', state.templateAttachments, 'removeTemplateAttachment');
  updateTemplatePreview();
};

window.removeComposeAttachment = function (idx) {
  state.composeAttachments.splice(idx, 1);
  renderAttachmentChips('camp-attachments-list', state.composeAttachments, 'removeComposeAttachment');
  renderComposePreview();
};

// ---------------- Templates ----------------
async function loadTemplates(highlightId = null) {
  const list = document.getElementById('templates-list');
  try {
    state.templates = await api('/api/templates');
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  if (!state.templates.length) {
    list.innerHTML = '<div class="empty-note">No templates yet. Click “+ New Template” to write your first one.</div>';
    return;
  }
  list.innerHTML = state.templates
    .map((t) => `
      <button type="button" class="template-card" data-id="${t.id}">
        <span class="template-card-name">${escapeHtml(t.name)}</span>
        <span class="template-card-subject">${escapeHtml(t.subject)}</span>
        <span class="template-card-meta">
          <span class="status-badge status-sent">${escapeHtml(t.category || 'General')}</span>
          ${t.attachments?.length ? `<span>${t.attachments.length} ${t.attachments.length === 1 ? 'file' : 'files'}</span>` : ''}
          <span>Changed ${fmtDate(t.updated_at)}</span>
        </span>
      </button>`)
    .join('');
  const card = highlightId && list.querySelector(`[data-id="${highlightId}"]`);
  if (card) {
    card.classList.add('just-saved');
    card.scrollIntoView({ block: 'nearest' });
    card.focus({ preventScroll: true });
  }
}

const NEW_TEMPLATE = {
  id: '',
  name: '',
  category: 'Outreach',
  subject: '',
  body_html: '<p>Hi {{name}},</p><p><br/></p><p>Best regards,<br/>{{sender_name}}</p>',
  attachments: []
};

function readTemplateForm() {
  return {
    name: document.getElementById('tpl-name').value,
    category: document.getElementById('tpl-category').value,
    subject: document.getElementById('tpl-subject').value,
    body_html: document.getElementById('tpl-editor').innerHTML,
    attachments: state.templateAttachments
  };
}

const templateHasChanges = () => JSON.stringify(readTemplateForm()) !== state.templateSaved;

// Opens the window with an existing template, or a blank one.
function openTemplateWindow(tpl = NEW_TEMPLATE) {
  const isNew = !tpl.id;
  document.getElementById('tpl-id').value = tpl.id;
  document.getElementById('tpl-name').value = tpl.name;
  document.getElementById('tpl-category').value = tpl.category || 'General';
  document.getElementById('tpl-subject').value = tpl.subject;
  document.getElementById('tpl-editor').innerHTML = tpl.body_html || '';
  state.templateAttachments = [...(tpl.attachments || [])];
  state.lastTplFocus = 'editor';
  renderAttachmentChips('tpl-attachments-list', state.templateAttachments, 'removeTemplateAttachment');
  document.getElementById('tpl-editor-title').textContent = isNew ? 'New template' : tpl.name;
  document.getElementById('btn-tpl-save').textContent = isNew ? 'Create template' : 'Save changes';
  document.getElementById('btn-tpl-duplicate').classList.toggle('hidden', isNew);
  document.getElementById('btn-tpl-delete').classList.toggle('hidden', isNew);
  state.templateSaved = JSON.stringify(readTemplateForm());

  document.getElementById('template-window').classList.remove('hidden');
  document.documentElement.classList.add('window-open');
  document.querySelector('.template-window-body').scrollTop = 0;
  document.getElementById(isNew ? 'tpl-name' : 'btn-tpl-back').focus();
  updateTemplatePreview();
}

function closeTemplateWindow() {
  document.getElementById('template-window').classList.add('hidden');
  document.documentElement.classList.remove('window-open');
}

async function leaveTemplateWindow() {
  if (templateHasChanges() && !(await confirmDialog({
    title: 'Go back without saving?',
    body: '<p>What you changed in this template will be lost.</p>',
    confirmText: 'Go back without saving',
    danger: true
  }))) return;
  const id = document.getElementById('tpl-id').value;
  closeTemplateWindow();
  const opener = id && document.querySelector(`#templates-list [data-id="${id}"]`);
  (opener || document.getElementById('btn-new-template-top')).focus();
}

async function saveTemplate() {
  const id = document.getElementById('tpl-id').value;
  return api(id ? `/api/templates/${id}` : '/api/templates', {
    method: id ? 'PUT' : 'POST',
    body: JSON.stringify(readTemplateForm())
  });
}

// Waits for a short pause in typing, so the server isn't asked on every key press.
let templatePreviewTimer;
function queueTemplatePreview() {
  clearTimeout(templatePreviewTimer);
  templatePreviewTimer = setTimeout(updateTemplatePreview, 250);
}

async function updateTemplatePreview() {
  clearTimeout(templatePreviewTimer);
  const seq = (state.templatePreviewSeq = (state.templatePreviewSeq || 0) + 1);
  const { subject, body_html } = readTemplateForm();
  let res;
  try {
    res = await api('/api/templates/preview', {
      method: 'POST',
      body: JSON.stringify({
        subject,
        body_html,
        variables: {
          name: 'Alex Morgan',
          company: 'Acme Corp',
          role: 'Head of Growth',
          custom_topic: 'email automation',
          event_name: 'Growth Summit 2026',
          event_date: 'Thursday at 2 PM'
        }
      })
    });
  } catch {
    return; // the next change tries again
  }
  if (seq !== state.templatePreviewSeq) return; // a newer preview was requested meanwhile
  document.getElementById('tpl-preview-subject').textContent = res.subject || '(Empty subject)';
  document.getElementById('tpl-preview-body').innerHTML = res.html || '<span class="muted">(Empty body)</span>';

  const attPreview = document.getElementById('tpl-preview-attachments');
  attPreview.classList.toggle('hidden', !state.templateAttachments.length);
  attPreview.textContent = `Attachments: ${state.templateAttachments.map((a) => a.originalName || a.filename).join(', ')}`;
}

// ---------------- Compose Campaign ----------------
const COMPOSE_LAST_STEP = 4;

// What a step still needs: a field that isn't filled in properly, 'people', or null when it is complete.
function composeStepProblem(step) {
  const panel = document.querySelector(`#compose-wizard .wizard-panel[data-step="${step}"]`);
  const invalid = [...panel.querySelectorAll('input, select, textarea')].find((el) => !el.checkValidity());
  return invalid || (step === 2 && !state.composeRecipients.length ? 'people' : null);
}

function showComposeStep(step, { focus = true } = {}) {
  state.composeStep = step;
  state.composeFurthest = focus ? Math.max(state.composeFurthest, step) : step; // without focus the wizard starts again
  document.querySelectorAll('#compose-wizard .wizard-panel').forEach((p) => {
    p.classList.toggle('hidden', Number(p.dataset.step) !== step);
  });
  document.querySelectorAll('#compose-wizard .wizard-tab').forEach((tab) => {
    const n = Number(tab.dataset.step);
    tab.classList.toggle('current', n === step);
    const left = n !== step && n < state.composeFurthest; // already been there
    const done = left && !composeStepProblem(n);
    tab.classList.toggle('done', done);
    tab.classList.toggle('missing', left && !done);
    tab.title = left && !done ? 'Something is missing here' : '';
    tab.querySelector('.wizard-num').textContent = done ? '✓' : left ? '!' : n;
    tab.parentElement.classList.toggle('passed', n < step);
    if (n === step) tab.setAttribute('aria-current', 'step');
    else tab.removeAttribute('aria-current');
  });
  document.getElementById('btn-compose-back').classList.toggle('hidden', step === 1);
  document.getElementById('btn-compose-next').classList.toggle('hidden', step === COMPOSE_LAST_STEP);
  document.getElementById('btn-compose-send').classList.toggle('hidden', step !== COMPOSE_LAST_STEP);
  if (focus) {
    document.getElementById('compose-wizard').scrollIntoView({ block: 'start' });
    document.getElementById(`compose-step-title-${step}`).focus({ preventScroll: true });
  }
}

// Checks steps in order and opens the first one that still needs something.
function composeStepsReady(first, last) {
  for (let step = first; step <= last; step++) {
    const problem = composeStepProblem(step);
    if (!problem) continue;
    if (state.composeStep !== step) showComposeStep(step);
    if (problem === 'people') {
      document.getElementById('camp-recipients-input').focus();
      toast('Add at least one valid recipient email address.', 'error');
    } else {
      problem.reportValidity();
    }
    return false;
  }
  return true;
}

async function loadComposeData() {
  const [templates, accounts] = await Promise.all([api('/api/templates'), api('/api/accounts')]);
  state.templates = templates;
  state.accounts = accounts;

  const acctSelect = document.getElementById('camp-sender-account');
  const prevAcct = acctSelect.value;
  acctSelect.innerHTML = accounts.length
    ? accounts
        .map(
          (a) =>
            `<option value="${a.id}">${escapeHtml(a.label)}${a.email ? ` — ${escapeHtml(a.email)}` : ''}${
              a.is_default ? ' (Default)' : ''
            }</option>`
        )
        .join('')
    : '<option value="">No email account yet</option>';
  if (prevAcct && accounts.some((a) => String(a.id) === prevAcct)) {
    acctSelect.value = prevAcct;
  } else {
    const def = accounts.find((a) => a.is_default) || accounts[0];
    if (def) acctSelect.value = String(def.id);
  }

  const select = document.getElementById('camp-template');
  const prevVal = select.value;
  select.innerHTML = state.templates
    .map((t) => `<option value="${t.id}">${escapeHtml(t.name)} — ${escapeHtml(t.subject)}</option>`)
    .join('');
  if (prevVal && state.templates.some((t) => String(t.id) === prevVal)) {
    select.value = prevVal;
  }
  const currentTplId = Number(select.value);
  if (state.lastComposeTemplateId !== currentTplId) {
    syncComposeAttachmentsFromTemplate();
  } else {
    renderAttachmentChips('camp-attachments-list', state.composeAttachments, 'removeComposeAttachment');
  }
  parseRecipientTextarea();
}

function syncComposeAttachmentsFromTemplate() {
  const tplId = Number(document.getElementById('camp-template').value);
  const tpl = state.templates.find((t) => t.id === tplId);
  state.lastComposeTemplateId = tplId;
  state.composeAttachments = Array.isArray(tpl?.attachments) ? [...tpl.attachments] : [];
  renderAttachmentChips('camp-attachments-list', state.composeAttachments, 'removeComposeAttachment');
}

function parseRecipientTextarea() {
  const raw = document.getElementById('camp-recipients-input').value;
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parsed = [];
  const seen = new Set();

  for (const line of lines) {
    const parts = line.split(',').map((p) => p.trim());
    const email = (parts[0] || '').toLowerCase();
    if (!email.includes('@') || seen.has(email)) continue;
    seen.add(email);
    const name = parts[1] || '';
    const company = parts[2] || '';
    const role = parts[3] || '';
    parsed.push({
      email,
      name,
      company,
      role,
      variables: { email, name, company, role }
    });
  }

  state.composeRecipients = parsed;
  renderComposePreview();
}

async function renderComposePreview() {
  const seq = ++state.composePreviewSeq;
  const list = state.composeRecipients;
  document.getElementById('compose-recipient-count').textContent = list.length;
  document.getElementById('compose-people-count').textContent = list.length;

  const sel = document.getElementById('compose-preview-select');
  const prevIdx = sel.value === '' ? 0 : Number(sel.value);
  const selectedIdx = Number.isInteger(prevIdx) && prevIdx >= 0 && prevIdx < list.length ? prevIdx : 0;

  sel.innerHTML = list.length
    ? list.map((r, i) => `<option value="${i}">${escapeHtml(r.name ? `${r.name} (${r.email})` : r.email)}</option>`).join('')
    : '<option value="">No recipients</option>';
  if (list.length) {
    sel.value = String(selectedIdx);
  }
  document.getElementById('btn-preview-prev').disabled = selectedIdx <= 0;
  document.getElementById('btn-preview-next').disabled = selectedIdx >= list.length - 1;

  const parsedBox = document.getElementById('compose-parsed-list');
  parsedBox.innerHTML = list.length
    ? list
        .map(
          (r, i) => `
      <div class="parsed-row">
        <span><strong>${escapeHtml(r.email)}</strong> ${r.name ? `· ${escapeHtml(r.name)}` : ''}</span>
        <span class="btn-row">
          <span class="muted">${escapeHtml(r.company || '')}</span>
          <button type="button" class="att-remove" onclick="removeComposeRecipient(${i})" title="Remove">✕</button>
        </span>
      </div>`
        )
        .join('')
    : '<div class="muted">Paste recipients, pick from Contacts, or upload a CSV to see parsed entries.</div>';

  const tplId = Number(document.getElementById('camp-template').value);
  const tpl = state.templates.find((t) => t.id === tplId);
  const acctId = Number(document.getElementById('camp-sender-account').value);
  const senderAcct = state.accounts.find((a) => a.id === acctId);
  const senderLabel = senderAcct
    ? `${senderAcct.sender_name ? `${senderAcct.sender_name} ` : ''}<${senderAcct.email || senderAcct.label}>`
    : 'No email account yet';
  document.getElementById('compose-preview-from').textContent = senderLabel;

  const ccVal = document.getElementById('camp-cc').value.trim();
  const bccVal = document.getElementById('camp-bcc').value.trim();
  const replyToVal = document.getElementById('camp-reply-to').value.trim();
  document.getElementById('compose-preview-cc-row').classList.toggle('hidden', !ccVal);
  document.getElementById('compose-preview-cc').textContent = ccVal;
  document.getElementById('compose-preview-bcc-row').classList.toggle('hidden', !bccVal);
  document.getElementById('compose-preview-bcc').textContent = bccVal;
  document.getElementById('compose-preview-replyto-row').classList.toggle('hidden', !replyToVal);
  document.getElementById('compose-preview-replyto').textContent = replyToVal;
  document.getElementById('compose-preview-att-row').classList.toggle('hidden', !state.composeAttachments.length);
  document.getElementById('compose-preview-att').textContent = state.composeAttachments
    .map((a) => a.originalName || a.filename)
    .join(', ');

  const target = list[selectedIdx];

  if (!tpl || !target) {
    document.getElementById('compose-preview-to').textContent = target ? target.email : '—';
    document.getElementById('compose-preview-subject').textContent = tpl ? tpl.subject : '—';
    document.getElementById('compose-preview-body').innerHTML = '<span class="muted">Select a template and add recipients to preview personalized output.</span>';
    return;
  }

  const varsWithSender = {
    ...target.variables,
    sender_name: senderAcct?.sender_name || senderAcct?.email || target.variables?.sender_name || ''
  };

  const rendered = await api('/api/templates/preview', {
    method: 'POST',
    body: JSON.stringify({
      subject: tpl.subject,
      body_html: tpl.body_html,
      variables: varsWithSender
    })
  });

  if (seq !== state.composePreviewSeq) return; // a newer preview was requested meanwhile

  document.getElementById('compose-preview-to').textContent = target.email;
  document.getElementById('compose-preview-subject').textContent = rendered.subject;
  document.getElementById('compose-preview-body').innerHTML = rendered.html;
}

function stepPreviewPerson(offset) {
  const sel = document.getElementById('compose-preview-select');
  const idx = Number(sel.value) + offset;
  if (idx < 0 || idx >= state.composeRecipients.length) return;
  sel.value = String(idx);
  renderComposePreview();
}

window.removeComposeRecipient = function (idx) {
  state.composeRecipients.splice(idx, 1);
  document.getElementById('camp-recipients-input').value = state.composeRecipients
    .map((r) => [r.email, r.name, r.company, r.role].filter(Boolean).join(', '))
    .join('\n');
  renderComposePreview();
};

// ---------------- Mail: one email to one person ----------------
const isEmailAddress = (text) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(text);
const splitAddresses = (text) => text.split(/[,;]/).map((part) => part.trim()).filter(Boolean);

async function loadMail() {
  renderMailAttachments();
  try {
    const [accounts, contacts] = await Promise.all([api('/api/accounts'), api('/api/contacts')]);
    state.accounts = accounts;
    state.contacts = contacts;
  } catch (err) {
    return toast(err.message, 'error');
  }
  const from = document.getElementById('mail-from');
  const previous = Number(from.value);
  from.innerHTML = state.accounts.length
    ? state.accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.email ? `${a.label} (${a.email})` : a.label)}</option>`).join('')
    : '<option value="">No email account yet. Ask your administrator.</option>';
  const chosen = state.accounts.find((a) => a.id === previous) || state.accounts.find((a) => a.is_default) || state.accounts[0];
  if (chosen) from.value = String(chosen.id);
  document.getElementById('mail-contact-options').innerHTML = state.contacts
    .map((c) => `<option value="${escapeHtml(c.email)}">${escapeHtml(c.name || '')}</option>`)
    .join('');
  updateMailPracticeNote();
  loadSentMail();
}

// The details a {{name}} in the mail stands for.
function mailDetails() {
  const email = document.getElementById('mail-to').value.trim().toLowerCase();
  const contact = state.contacts.find((c) => (c.email || '').toLowerCase() === email) || {};
  const account = state.accounts.find((a) => a.id === Number(document.getElementById('mail-from').value)) || {};
  const name = contact.name || '';
  return {
    email,
    name,
    first_name: name.split(/\s+/)[0],
    company: contact.company || '',
    role: contact.role || '',
    sender_name: account.sender_name || account.email || state.user.name
  };
}

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const fillIn = (text, details, clean = (value) => value) => text.replace(PLACEHOLDER, (all, key) => (details[key] ? clean(details[key]) : all));

function mailIsPractice() {
  const account = state.accounts.find((a) => a.id === Number(document.getElementById('mail-from').value));
  return account ? account.provider_type === 'demo' : false;
}

function updateMailPracticeNote() {
  document.getElementById('mail-practice-note').textContent = mailIsPractice() ? 'Practice account: no real email is sent.' : '';
}

function renderMailAttachments() {
  renderAttachmentChips('mail-attachments-list', state.mailAttachments, 'removeMailAttachment');
}

window.removeMailAttachment = function (idx) {
  state.mailAttachments.splice(idx, 1);
  renderMailAttachments();
};

function showMailError(text) {
  const el = document.getElementById('mail-error');
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}

function resetMailForm() {
  showMailError('');
  for (const id of ['mail-to', 'mail-cc', 'mail-bcc', 'mail-subject']) document.getElementById(id).value = '';
  document.getElementById('mail-editor').innerHTML = '';
  state.mailAttachments = [];
  renderMailAttachments();
}

async function loadSentMail() {
  const list = document.getElementById('mail-sent-list');
  let mails;
  try {
    // Mail from this tab has its own subject and exactly one person.
    mails = (await api('/api/campaigns')).filter((c) => c.subject_override && c.total_recipients === 1).slice(0, 20);
  } catch {
    return;
  }
  list.innerHTML = mails.length
    ? mails.map((c) => {
        const [tone, text] = c.failed_count ? ['failed', 'Couldn’t send']
          : c.replied_count ? ['replied', 'Replied']
          : c.opened_count ? ['opened-by', 'Opened']
          : c.sent_count ? ['sent', 'Sent'] : ['queued', 'Sending'];
        return `
      <button type="button" class="mail-sent-item" data-id="${c.id}">
        <strong>${escapeHtml(c.subject_override)}</strong>
        <span class="muted">${escapeHtml(c.name)}</span>
        <span class="mail-sent-meta"><span class="status-badge status-${tone}">${text}</span><span class="muted">${fmtDate(c.created_at)}</span></span>
      </button>`;
      }).join('')
    : '<div class="empty-note">Mail you send from here is listed here.</div>';
}

// Returns what is wrong and which field to go to, or null when it can be sent.
function mailProblem() {
  const value = (id) => document.getElementById(id).value.trim();
  const to = value('mail-to');
  if (!to) return ['mail-to', 'Add the email address of the person you’re writing to.'];
  if (splitAddresses(to).length > 1) return ['mail-to', 'Mail goes to one person at a time.'];
  if (!isEmailAddress(to)) return ['mail-to', 'That email address doesn’t look right.'];
  for (const [id, label] of [['mail-cc', 'Cc'], ['mail-bcc', 'Bcc']]) {
    const wrong = splitAddresses(value(id)).find((address) => !isEmailAddress(address));
    if (wrong) return [id, `${label}: “${wrong}” isn’t a valid email address.`];
  }
  if (!value('mail-subject')) return ['mail-subject', 'Add a subject.'];
  const editor = document.getElementById('mail-editor');
  if (!editor.textContent.trim() && !editor.querySelector('img')) return ['mail-editor', 'Write a message.'];
  const details = mailDetails();
  for (const [id, text] of [['mail-subject', value('mail-subject')], ['mail-editor', editor.textContent]]) {
    const empty = [...text.matchAll(PLACEHOLDER)].find(([, key]) => !details[key]);
    if (empty) return [id, `Replace ${empty[0]} with your own text. MailPulse doesn’t know it for this person.`];
  }
  return null;
}

// Waits for the mail to leave, so “sent” is only shown when it really was.
async function waitForMail(campaignId) {
  for (let tries = 0; tries < 45; tries++) {
    await new Promise((resolve) => setTimeout(resolve, tries < 5 ? 400 : 1000));
    const person = (await api(`/api/campaigns/${campaignId}`)).recipients[0];
    if (person && !['queued', 'sending'].includes(person.status)) return person;
  }
  return null;
}

async function sendMail() {
  showMailError('');
  const problem = mailProblem();
  if (problem) {
    document.getElementById(problem[0]).focus();
    return showMailError(problem[1]);
  }
  const value = (id) => document.getElementById(id).value.trim();
  const email = value('mail-to').toLowerCase();
  const contact = state.contacts.find((c) => (c.email || '').toLowerCase() === email);
  const practice = mailIsPractice();
  const details = mailDetails();
  let created;
  try {
    created = await api('/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({
        name: `Mail to ${contact?.name ? `${contact.name} (${email})` : email}`,
        sender_account_id: Number(value('mail-from')) || undefined,
        subject_override: fillIn(value('mail-subject'), details),
        body_html_override: fillIn(document.getElementById('mail-editor').innerHTML, details, escapeHtml),
        cc: splitAddresses(value('mail-cc')).join(', '),
        bcc: splitAddresses(value('mail-bcc')).join(', '),
        attachments: state.mailAttachments,
        delay_ms: 0,
        recipients: [{ email, name: contact?.name || '', company: contact?.company || '', role: contact?.role || '' }],
        start_immediately: true
      })
    });
  } catch (err) {
    return showMailError(err.message); // nothing was sent: the mail stays in the form
  }
  const person = await waitForMail(created.id).catch(() => null);
  if (person?.status === 'failed') {
    showMailError(`This mail couldn’t be sent (${person.error_message || 'unknown problem'}). It’s still here, so you can try again.`);
  } else {
    resetMailForm();
    if (!person) toast('Still sending. Check “Sent mail” in a moment.', 'info');
    else toast(practice ? 'Practice mail done. No real email was sent.' : `Sent to ${email}.`, 'success');
  }
  loadSentMail();
}

function bindMailEvents() {
  const editor = document.getElementById('mail-editor');
  document.querySelectorAll('#mail-toolbar .tb-btn').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selected text selected
    btn.addEventListener('click', () => {
      let link = null;
      if (btn.dataset.cmd === 'createLink') {
        link = prompt('Paste the web address:', 'https://');
        if (!link || link === 'https://') return;
      }
      editor.focus();
      if (link && window.getSelection().isCollapsed) {
        document.execCommand('insertHTML', false, `<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>`);
      } else {
        document.execCommand(btn.dataset.cmd, false, link);
      }
    });
  });

  const addFiles = async (files) => {
    if (!files?.length) return;
    const send = document.getElementById('btn-mail-send');
    await withBusy(send, 'Uploading…', async () => {
      try {
        state.mailAttachments.push(...(await uploadFilesToServer(files)));
        renderMailAttachments();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  };
  const input = document.getElementById('mail-attachment-input');
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('change', async () => {
    await addFiles(input.files);
    input.value = '';
  });
  bindAttachmentDropzone('mail-attachments-dropzone', 'mail-attachment-input', addFiles);

  document.getElementById('mail-from').addEventListener('change', updateMailPracticeNote);
  document.getElementById('mail-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn-mail-send');
    if (!btn.disabled) withBusy(btn, 'Sending…', sendMail);
  });
  document.getElementById('btn-mail-clear').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Clear this mail?', body: '<p>Everything you typed and attached here is removed.</p>', confirmText: 'Clear mail', danger: true });
    if (ok) resetMailForm();
  });
  document.getElementById('mail-sent-list').addEventListener('click', async (e) => {
    const id = e.target.closest('.mail-sent-item')?.dataset.id;
    if (!id) return;
    try {
      await openThreadDrawer((await api(`/api/campaigns/${id}`)).recipients[0].id);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// ---------------- Campaigns & Tracker ----------------
async function loadCampaigns() {
  state.campaigns = await api('/api/campaigns');
  const tbody = document.getElementById('campaigns-table-body');
  if (!state.campaigns.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-note">You haven’t sent anything yet. Click “Send new emails” to begin.</td></tr>';
  } else {
    tbody.innerHTML = state.campaigns
      .map((c) => {
        const pct = c.total_recipients > 0 ? Math.round(((c.sent_count + c.failed_count) / c.total_recipients) * 100) : 0;
        return `
        <tr>
          <td><strong>${escapeHtml(c.name)}</strong><div class="muted">${escapeHtml(c.sender_email || c.sender_label || c.provider_mode)} · ${fmtDate(c.created_at)}</div></td>
          <td>${escapeHtml(c.template_name || 'Custom')}</td>
          <td>${statusBadge(c.status)}</td>
          <td>
            <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
            <div class="muted">${pct}%</div>
          </td>
          <td>${c.sent_count} / ${c.total_recipients}</td>
          <td>${c.opened_count || 0} <span class="muted">(${percent(c.opened_count || 0, c.sent_count)}%)</span></td>
          <td><strong>${c.replied_count}</strong> <span class="muted">(${percent(c.replied_count, c.sent_count)}%)</span></td>
          <td>
            <div class="btn-row">
              <button class="btn btn-secondary btn-xs" onclick="openCampaignDetail(${c.id})">View</button>
              <button class="btn btn-danger btn-xs" onclick="deleteCampaign(${c.id})">Delete</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  if (state.selectedCampaignId) {
    await refreshCampaignDetail();
  }
}

window.openCampaignDetail = async function (id) {
  state.selectedCampaignId = id;
  if (state.view !== 'campaigns') setView('campaigns');
  else updateUrlView('campaigns', id);
  document.getElementById('campaigns-list-card').classList.add('hidden');
  document.getElementById('campaign-detail-card').classList.remove('hidden');
  await refreshCampaignDetail();
};

async function refreshCampaignDetail() {
  if (!state.selectedCampaignId) return;
  const data = await api(`/api/campaigns/${state.selectedCampaignId}`);
  state.campaignDetail = data;
  const c = data.campaign;

  const extras = [];
  if (c.cc) extras.push(`CC: ${c.cc}`);
  if (c.bcc) extras.push(`BCC: ${c.bcc}`);
  if (c.reply_to) extras.push(`Reply-To: ${c.reply_to}`);
  if (c.attachments?.length) extras.push(`Attachments: ${c.attachments.length}`);

  document.getElementById('detail-campaign-name').textContent = c.name;
  document.getElementById('detail-campaign-meta').textContent =
    `Sent from ${c.sender_email || c.sender_label || c.provider_mode} · Email: ${c.template_name || 'Custom'} · ${statusLabel(c.status)}${
      extras.length ? ` · ${extras.join(' · ')}` : ''
    }`;
  document.getElementById('btn-detail-export').dataset.url = `/api/campaigns/${c.id}/export`;

  document.getElementById('btn-detail-pause').classList.toggle('hidden', c.status !== 'running');
  document.getElementById('btn-detail-resume').classList.toggle('hidden', c.status === 'running' || c.status === 'completed');

  document.getElementById('detail-stats-bar').innerHTML = `
    <div class="mini-stat"><span>People</span><strong>${c.total_recipients}</strong></div>
    <div class="mini-stat"><span>Sent</span><strong>${c.sent_count}</strong></div>
    <div class="mini-stat"><span>Opened</span><strong>${c.opened_count || 0} <small>${percent(c.opened_count || 0, c.sent_count)}%</small></strong></div>
    <div class="mini-stat"><span>Replied</span><strong>${c.replied_count} <small>${percent(c.replied_count, c.sent_count)}%</small></strong></div>
    <div class="mini-stat"><span>Couldn’t send</span><strong>${c.failed_count}</strong></div>
  `;

  renderDetailRecipients();
}

function renderDetailRecipients() {
  const data = state.campaignDetail;
  if (!data) return;
  const q = state.detailSearch.toLowerCase();
  const filter = state.detailFilter;

  const filtered = data.recipients.filter((r) => {
    const replied = r.status === 'replied' || r.reply_count > 0;
    const opened = r.open_count > 0 || replied;
    let matchesStatus = true;
    if (filter === 'opened') matchesStatus = r.open_count > 0 && !replied;
    else if (filter === 'unopened') matchesStatus = r.status === 'sent' && !opened;
    else if (filter !== 'all') matchesStatus = r.status === filter;
    const matchesSearch = !q || r.email.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  const tbody = document.getElementById('detail-recipients-body');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-note">No one matches this filter.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((r) => {
      const canSim = (r.status === 'sent' || r.status === 'replied') && data.campaign.provider_mode === 'demo';
      return `
      <tr>
        <td>
          <strong>${escapeHtml(r.name || r.email)}</strong>
          <div class="muted">${escapeHtml(r.email)}</div>
        </td>
        <td>
          ${statusBadge(r.status)}
          ${r.error_message ? `<div class="muted" style="color:#dc2626">${escapeHtml(r.error_message)}</div>` : ''}
        </td>
        <td>${fmtDate(r.sent_at)}</td>
        <td>${
          r.open_count > 0
            ? `<span class="status-badge status-opened-by">Opened${r.open_count > 1 ? ` ${r.open_count}×` : ''}</span><div class="muted">${fmtDate(r.first_opened_at)}</div>`
            : r.status === 'replied' || r.reply_count > 0
              ? '<span class="muted">Replied</span>'
              : '<span class="muted">Not yet</span>'
        }</td>
        <td>${fmtDate(r.replied_at)}</td>
        <td>${r.last_reply_snippet ? escapeHtml(r.last_reply_snippet) : '<span class="muted">—</span>'}</td>
        <td>
          <div class="btn-row">
            <button class="btn btn-secondary btn-xs" onclick="openThreadDrawer(${r.id})">Open</button>
            ${canSim ? `<button class="btn btn-secondary btn-xs" onclick="simulateReply(${r.id})" title="Practice mode only">Try a fake reply</button>` : ''}
          </div>
        </td>
      </tr>`;
    })
    .join('');
}

window.simulateReply = async function (recipientId) {
  try {
    await api(`/api/recipients/${recipientId}/simulate-reply`, { method: 'POST', body: JSON.stringify({}) });
    toast('Practice reply added.', 'success');
    await refreshCampaignDetail();
    loadDashboard();
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.deleteCampaign = async function (id) {
  const ok = await confirmDialog({
    title: 'Delete this campaign?',
    body: '<p>It leaves your lists, with its replies. Your administrator’s reports still count it, and emails that were already sent can’t be recalled.</p>',
    confirmText: 'Delete campaign',
    danger: true
  });
  if (!ok) return;
  await api(`/api/campaigns/${id}`, { method: 'DELETE' });
  toast('Campaign deleted.', 'info');
  loadCampaigns();
};

// ---------------- Thread Drawer ----------------
// Emails from other people are untrusted HTML: show them inside a locked-down iframe (no scripts, no same-origin access).
function safeEmailFrame(html) {
  if (!html) return '<span class="muted">(No content)</span>';
  const doc = `<!DOCTYPE html><html><head><base target="_blank"><meta charset="utf-8"><style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.5;color:#111827;margin:0;word-wrap:break-word;overflow:hidden}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`;
  return `<iframe class="email-frame" sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin" referrerpolicy="no-referrer" srcdoc="${escapeHtml(doc)}" onload="try{this.style.height=(this.contentDocument.documentElement.scrollHeight+24)+'px'}catch(e){}"></iframe>`;
}

function repliesHtml(replies, email) {
  if (!replies.length) return `<div class="empty-note">${escapeHtml(email)} hasn’t replied yet.</div>`;
  return replies
    .map((r) => {
      const bounce = isBounceRow(r);
      return `
        <div class="thread-msg ${bounce ? 'bounce' : 'reply'}">
          <div class="thread-msg-head">
            <strong>${bounce ? 'Not delivered —' : 'Reply from'} ${escapeHtml(r.from_name || r.from_email)}</strong>
            <span>${fmtDate(r.received_at)}</span>
          </div>
          <div style="font-weight:600;margin-bottom:6px" class="${bounce ? 'bounce-text' : ''}">${escapeHtml(r.subject)}</div>
          ${safeEmailFrame(r.body_html || `<pre style="white-space:pre-wrap;font-family:inherit;margin:0">${escapeHtml(r.body_text)}</pre>`)}
        </div>
      `;
    })
    .join('');
}

window.openThreadDrawer = async function (recipientId) {
  const data = await api(`/api/recipients/${recipientId}/thread`);
  const { recipient, replies } = data;
  document.getElementById('drawer-title').textContent = recipient.name || recipient.email;
  document.getElementById('drawer-subtitle').textContent = `${recipient.email} · Campaign: ${recipient.campaign_name}`;

  let html = `
    <div class="thread-msg">
      <div class="thread-msg-head">
        <strong>You sent</strong>
        <span>${fmtDate(recipient.sent_at)}</span>
      </div>
      <div style="font-weight:600;margin-bottom:6px">${escapeHtml(recipient.rendered_subject)}</div>
      ${safeEmailFrame(recipient.rendered_html)}
    </div>
    <div class="open-info ${recipient.open_count > 0 ? 'was-opened' : ''}">
      ${
        recipient.open_count > 0
          ? `<strong>Opened ${recipient.open_count} ${recipient.open_count === 1 ? 'time' : 'times'}</strong> — first on ${fmtDate(recipient.first_opened_at)}, last on ${fmtDate(recipient.last_opened_at)}`
          : 'Not opened yet (or their email app is blocking images).'
      }
    </div>
  `;

  html += repliesHtml(replies, recipient.email);
  document.getElementById('drawer-body').innerHTML = html;
  document.getElementById('thread-drawer-backdrop').classList.remove('hidden');
  loadDashboard();
  if (state.view === 'replies') loadReplies();
};

// ---------------- Replies Inbox ----------------
async function loadReplies() {
  const q = document.getElementById('replies-search').value.trim();
  const rows = await api(`/api/replies${q ? `?search=${encodeURIComponent(q)}` : ''}`);
  const list = document.getElementById('replies-inbox-list');
  if (!rows.length) {
    list.innerHTML = '<div class="empty-note">No replies yet. When someone writes back, it will appear here.</div>';
    return;
  }
  list.innerHTML = rows
    .map((r) => {
      const bounce = isBounceRow(r);
      const isUnread = !bounce && !r.is_read;
      const cls = bounce ? 'bounce' : isUnread ? 'success-reply' : 'read-reply';
      const textCls = bounce ? 'bounce-text' : isUnread ? 'reply-text' : '';
      const badgeCls = bounce ? 'status-failed' : isUnread ? 'status-replied' : 'status-opened';
      const badgeText = bounce ? 'Not delivered' : isUnread ? 'New reply' : 'Read';
      return `
    <div class="inbox-item ${cls}" onclick="openThreadDrawer(${r.recipient_id})">
      <div class="feed-top">
        <span class="${textCls}">${escapeHtml(r.from_name || r.from_email)} &lt;${escapeHtml(r.from_email)}&gt;</span>
        <span class="muted"><span class="status-badge ${badgeCls}">${badgeText}</span> ${fmtDate(r.received_at)}</span>
      </div>
      <div class="muted">From campaign <strong>${escapeHtml(r.campaign_name)}</strong> · ${escapeHtml(r.subject)}</div>
      <div class="feed-snippet ${textCls}">${escapeHtml(r.snippet)}</div>
    </div>`;
    })
    .join('');
}

// ---------------- Contacts ----------------
function contactToRecipientLine(c) {
  return [c.email, c.name, c.company, c.role].filter(Boolean).join(', ');
}

function sendToContactsList(contactsList, suggestedName = '') {
  if (!contactsList.length) return toast('Select at least one contact first.', 'info');
  setView('compose');
  showComposeStep(1, { focus: false });
  loadComposeData().then(() => {
    document.getElementById('camp-recipients-input').value = contactsList.map(contactToRecipientLine).join('\n');
    const nameInput = document.getElementById('camp-name');
    if (!nameInput.value.trim() && suggestedName) {
      nameInput.value = suggestedName;
    }
    parseRecipientTextarea();
    toast(`${contactsList.length} ${contactsList.length === 1 ? 'person' : 'people'} added to the campaign.`, 'success');
  });
}

function updateContactsSelectionUi() {
  const count = state.selectedContactIds.size;
  const label = document.getElementById('contacts-selected-count');
  const btn = document.getElementById('btn-send-selected-contacts');
  if (label) label.textContent = `${count} selected`;
  if (btn) btn.disabled = count === 0;

  const selectAll = document.getElementById('contacts-select-all');
  if (selectAll) {
    const visibleChecks = Array.from(document.querySelectorAll('#contacts-table-body .contact-check'));
    selectAll.checked = visibleChecks.length > 0 && visibleChecks.every((cb) => cb.checked);
  }
}

async function loadContacts() {
  state.contacts = await api('/api/contacts');
  const validIds = new Set(state.contacts.map((c) => c.id));
  state.selectedContactIds = new Set([...state.selectedContactIds].filter((id) => validIds.has(id)));
  renderContactsTable();
}

function renderContactsTable() {
  document.getElementById('contacts-count').textContent = state.contacts.length;
  const q = (document.getElementById('contacts-search')?.value || '').trim().toLowerCase();
  const filtered = state.contacts.filter(
    (c) =>
      !q ||
      (c.email || '').toLowerCase().includes(q) ||
      (c.name || '').toLowerCase().includes(q) ||
      (c.company || '').toLowerCase().includes(q)
  );

  const tbody = document.getElementById('contacts-table-body');
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-note">${state.contacts.length ? 'No contacts match your search.' : 'No contacts yet. Click “Create contact” to add one person or upload a CSV file.'}</td></tr>`;
    updateContactsSelectionUi();
    return;
  }

  tbody.innerHTML = filtered
    .map(
      (c) => `
    <tr>
      <td class="bulk-only"><input type="checkbox" class="contact-check" data-id="${c.id}" ${
        state.selectedContactIds.has(c.id) ? 'checked' : ''
      } onchange="toggleContactCheck(${c.id}, this.checked)" /></td>
      <td><strong>${escapeHtml(c.name || '—')}</strong></td>
      <td>${escapeHtml(c.email)}</td>
      <td>${escapeHtml(c.company || '—')}</td>
      <td>${escapeHtml(c.role || '—')}</td>
      <td>
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-xs" onclick="sendToSingleContact(${c.id})">Send</button>
          <button type="button" class="btn btn-secondary btn-xs" onclick="editContact(${c.id})">Edit</button>
          <button type="button" class="btn btn-danger btn-xs" onclick="deleteContact(${c.id})">Remove</button>
        </div>
      </td>
    </tr>`
    )
    .join('');

  updateContactsSelectionUi();
}

window.toggleContactCheck = function (id, checked) {
  if (checked) state.selectedContactIds.add(id);
  else state.selectedContactIds.delete(id);
  updateContactsSelectionUi();
};

window.sendToSingleContact = function (id) {
  const c = state.contacts.find((item) => item.id === id);
  if (!c) return;
  document.getElementById('mail-to').value = c.email;
  setView('mail');
  document.getElementById('mail-subject').focus();
};

function renderComposeContactPicker() {
  const listEl = document.getElementById('compose-picker-list');
  if (!listEl) return;
  const q = (document.getElementById('compose-picker-search')?.value || '').trim().toLowerCase();
  const filtered = state.contacts.filter(
    (c) =>
      !q ||
      (c.email || '').toLowerCase().includes(q) ||
      (c.name || '').toLowerCase().includes(q) ||
      (c.company || '').toLowerCase().includes(q)
  );
  if (!filtered.length) {
    listEl.innerHTML = '<div class="muted">No saved contacts match.</div>';
    return;
  }
  if (state.pickerForMail) {
    listEl.innerHTML = filtered
      .map((c) => `
      <button type="button" class="picker-item" onclick="pickMailContact(${c.id})">
        <span><strong>${escapeHtml(c.name || c.email)}</strong> · ${escapeHtml(c.email)}</span>
        <span class="muted" style="margin-left:auto">${escapeHtml(c.company || '')}</span>
      </button>`)
      .join('');
    return;
  }
  listEl.innerHTML = filtered
    .map(
      (c) => `
    <label class="picker-item">
      <input type="checkbox" ${state.pickerSelectedIds.has(c.id) ? 'checked' : ''} onchange="togglePickerContact(${c.id}, this.checked)" />
      <span><strong>${escapeHtml(c.name || c.email)}</strong> · ${escapeHtml(c.email)}</span>
      <span class="muted" style="margin-left:auto">${escapeHtml(c.company || '')}</span>
    </label>`
    )
    .join('');
}

window.togglePickerContact = function (id, checked) {
  if (checked) state.pickerSelectedIds.add(id);
  else state.pickerSelectedIds.delete(id);
};

// The window for adding contacts, one by one or from a file, and for changing one.
function openContactWindow(contact = null) {
  document.getElementById('contact-form').reset();
  document.getElementById('contact-id').value = contact ? String(contact.id) : '';
  for (const key of ['email', 'name', 'company', 'role']) document.getElementById(`contact-${key}`).value = contact?.[key] || '';
  document.getElementById('contact-form-title').textContent = contact ? 'Edit contact' : 'Create contacts';
  document.getElementById('contact-ways').classList.toggle('hidden', Boolean(contact));
  showContactWay('one');
  document.getElementById('contact-window').classList.remove('hidden');
  document.getElementById('contact-email').focus();
}

function closeContactWindow() {
  document.getElementById('contact-window').classList.add('hidden');
  state.csvContacts = null;
}

function showContactError(text) {
  const el = document.getElementById('contact-error');
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}

function showContactWay(way) {
  const csv = way === 'csv';
  document.querySelectorAll('#contact-ways button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.way === way));
  document.getElementById('contact-one').classList.toggle('hidden', csv);
  document.getElementById('contact-csv').classList.toggle('hidden', !csv);
  document.getElementById('contact-email').required = !csv;
  csvPick++; // a file still being read belongs to the earlier choice
  showCsvContacts(null);
}

// Shows who is in the chosen file. Nothing is saved before the button is pressed.
function showCsvContacts(found) {
  state.csvContacts = found;
  showContactError('');
  const save = document.getElementById('btn-save-contact');
  const box = document.getElementById('contacts-csv-found');
  const csv = !document.getElementById('contact-csv').classList.contains('hidden');
  const people = (n) => `${n} ${n === 1 ? 'contact' : 'contacts'}`;
  save.disabled = csv && !found?.count;
  save.textContent = !csv ? (document.getElementById('contact-id').value ? 'Save changes' : 'Save contact') : found?.count ? `Add ${people(found.count)}` : 'Add contacts';
  box.classList.toggle('hidden', !found);
  if (!found) return;
  const notes = [
    found.skipped && `${found.skipped} ${found.skipped === 1 ? 'row has' : 'rows have'} no valid email address and will be left out.`,
    found.repeated && `${found.repeated} repeated ${found.repeated === 1 ? 'address' : 'addresses'} will be added once.`
  ].filter(Boolean);
  const SHOWN = 50;
  box.innerHTML = `
    <strong>${found.count ? `${people(found.count)} in ${escapeHtml(found.file)}` : `No contacts found in ${escapeHtml(found.file)}`}</strong>
    ${notes.map((note) => `<p class="muted">${note}</p>`).join('')}
    ${found.count ? `<div class="table-wrap csv-preview"><table class="data-table">
      <thead><tr><th>Email</th><th>Name</th><th>Company</th><th>Role</th></tr></thead>
      <tbody>${found.recipients.slice(0, SHOWN).map((r) => `<tr><td>${escapeHtml(r.email)}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.company)}</td><td>${escapeHtml(r.role)}</td></tr>`).join('')}</tbody>
    </table></div>${found.count > SHOWN ? `<p class="muted">The first ${SHOWN} are shown. All ${found.count} will be added.</p>` : ''}` : ''}`;
}

// Excel saves CSV files in different encodings, so names with accents need the right one.
async function readCsvFile(file) {
  if (/\.(xlsx?|ods|numbers)$/i.test(file.name)) throw new Error('This is a spreadsheet, not a CSV file. Open it, use Save As, pick CSV, then upload that file.');
  if (file.size > 20 * 1024 * 1024) throw new Error('This file is too big. Split it into files of up to 20 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

let csvPick = 0;
async function pickCsvContacts(files) {
  const file = files?.[0];
  if (!file) return;
  const pick = ++csvPick;
  showCsvContacts(null);
  try {
    const csv = await readCsvFile(file);
    if (!csv.trim()) throw new Error('This file is empty.');
    const found = await api('/api/contacts/import-csv', { method: 'POST', body: JSON.stringify({ csv, saveToContacts: false }) });
    if (pick === csvPick) showCsvContacts({ ...found, csv, file: file.name });
  } catch (err) {
    if (pick === csvPick) showContactError(err.message);
  }
}

async function saveContactWindow() {
  showContactError('');
  const id = document.getElementById('contact-id').value;
  const file = state.csvContacts;
  const usesFile = !document.getElementById('contact-csv').classList.contains('hidden');
  const contact = Object.fromEntries(['email', 'name', 'company', 'role'].map((key) => [key, document.getElementById(`contact-${key}`).value.trim()]));
  let message;
  try {
    if (usesFile) {
      const { count } = await api('/api/contacts/import-csv', { method: 'POST', body: JSON.stringify({ csv: file.csv, saveToContacts: true }) });
      message = `${count} ${count === 1 ? 'contact' : 'contacts'} added.`;
    } else {
      await api(id ? `/api/contacts/${id}` : '/api/contacts', { method: id ? 'PUT' : 'POST', body: JSON.stringify(contact) });
      message = id ? 'Changes saved.' : 'Contact saved.';
    }
  } catch (err) {
    return showContactError(err.message);
  }
  closeContactWindow();
  toast(message, 'success');
  loadContacts();
}

window.editContact = function (id) {
  const contact = state.contacts.find((item) => item.id === id);
  if (contact) openContactWindow(contact);
};

window.deleteContact = async function (id) {
  if (!(await confirmDialog({ title: 'Remove this contact?', body: '<p>Emails you already sent to them are not affected.</p>', confirmText: 'Remove', danger: true }))) return;
  await api(`/api/contacts/${id}`, { method: 'DELETE' });
  loadContacts();
};

// ---------------- Settings & Sender Accounts ----------------
async function loadSettings() {
  const [s, accounts] = await Promise.all([api('/api/settings'), api('/api/accounts')]);
  state.settings = s;
  state.accounts = accounts;

  renderSenderAccounts();

  document.querySelectorAll('input[name="provider_mode"]').forEach((r) => {
    r.checked = r.value === s.provider_mode;
  });
  document.getElementById('set-gmail-user').value = s.gmail_user || '';
  document.getElementById('set-sender-name').value = s.sender_name || '';
  document.getElementById('set-app-password').value = '';
  document.getElementById('app-pass-status').textContent = s.has_app_password ? '(Saved)' : '(Not set)';
  document.getElementById('set-oauth-client-id').value = s.google_client_id || '';
  document.getElementById('set-oauth-secret').value = '';
  document.getElementById('oauth-secret-status').textContent = s.has_google_secret ? '(Saved)' : '(Not set)';
  document.getElementById('set-oauth-redirect').value = s.google_redirect_uri || 'http://localhost:3000/api/auth/google/callback';
  document.getElementById('set-auto-sync').value = String(s.auto_sync_minutes ?? 2);
  document.getElementById('set-default-delay').value = String(s.default_delay_ms ?? 2500);

  document.getElementById('set-public-url').value = s.public_base_url || '';
  const tr = s.open_tracking || {};
  const badge = document.getElementById('tracking-status-badge');
  badge.textContent = tr.enabled ? 'On' : tr.configured ? 'Address not usable' : 'Off';
  badge.className = `status-badge ${tr.enabled ? 'status-replied' : 'status-queued'}`;
  state.lastOpenTracking = Boolean(tr.enabled);

  document.getElementById('btn-disconnect-google').classList.toggle('hidden', !s.has_google_tokens);
  document.getElementById('oauth-connected-label').textContent = s.has_google_tokens
    ? `Connected as ${s.oauth_email || s.gmail_user}`
    : 'Not connected';

  const defAcct = accounts.find((a) => a.is_default) || accounts[0];
  updateSidebarStatus({
    providerMode: defAcct ? defAcct.provider_type : s.provider_mode,
    gmailUser: defAcct ? defAcct.email : s.gmail_user,
    lastReplySyncAt: s.last_reply_sync_at
  });
}

function renderSenderAccounts() {
  const list = document.getElementById('sender-accounts-list');
  if (!state.accounts.length) {
    list.innerHTML = '<div class="empty-note">No email account connected yet. Click “Add Gmail accounts” or one of the other buttons above to connect one.</div>';
    return;
  }

  const typeLabel = {
    oauth2: 'Gmail API (OAuth2)',
    outlook_oauth2: 'Outlook (Graph API)',
    smtp_pop3: 'SMTP + POP3/IMAP',
    app_password: 'Gmail App Password',
    demo: 'Practice mode'
  };

  list.innerHTML = state.accounts
    .map((a) => {
      const info =
        a.provider_type === 'smtp_pop3'
          ? `${a.email} · SMTP ${a.smtp_host}:${a.smtp_port} · ${(a.inbound_protocol || 'pop3').toUpperCase()} ${a.inbound_host}:${a.inbound_port}`
          : a.email || 'Not connected';
      return `
      <div class="account-card ${a.is_default ? 'is-default' : ''}">
        <div>
          <div class="btn-row">
            <strong>${escapeHtml(a.label)}</strong>
            <span class="status-badge status-sent">${typeLabel[a.provider_type] || a.provider_type}</span>
            ${a.is_default ? '<span class="status-badge status-replied">Used by default</span>' : ''}
          </div>
          <div class="muted" style="margin-top:3px">${escapeHtml(info)}</div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary btn-xs" onclick="testSenderAccount(${a.id}, this)">Test</button>
          ${a.provider_type === 'oauth2' ? `<button type="button" class="btn btn-primary btn-xs" onclick="connectAccountGoogle(${a.id})">${a.has_google_tokens ? 'Reconnect Google' : 'Connect Google'}</button>` : ''}
          ${a.provider_type === 'outlook_oauth2' ? `<button type="button" class="btn btn-primary btn-xs" onclick="connectAccountMicrosoft(${a.id})">${a.has_microsoft_tokens ? 'Reconnect Microsoft' : 'Connect Microsoft'}</button>` : ''}
          ${!a.is_default ? `<button type="button" class="btn btn-secondary btn-xs" onclick="setDefaultAccount(${a.id})">Use by default</button>` : ''}
          <button type="button" class="btn btn-secondary btn-xs" onclick="editSenderAccount(${a.id})">Edit</button>
          <button type="button" class="btn btn-danger btn-xs" onclick="deleteSenderAccount(${a.id})">Delete</button>
        </div>
      </div>`;
    })
    .join('');
}

function toggleAccountProviderFields() {
  const type = document.getElementById('acct-provider-type').value;
  document.getElementById('acct-section-smtp-pop3').classList.toggle('hidden', type !== 'smtp_pop3');
  document.getElementById('acct-section-app-pass').classList.toggle('hidden', type !== 'app_password');
  document.getElementById('acct-section-oauth2').classList.toggle('hidden', type !== 'oauth2');
}

function applyRediffPreset(pro = false) {
  document.getElementById('acct-provider-type').value = 'smtp_pop3';
  toggleAccountProviderFields();
  if (pro) {
    if (!document.getElementById('acct-label').value) {
      document.getElementById('acct-label').value = 'Rediffmail Pro (marketing@spacetechdubai.com)';
    }
    if (!document.getElementById('acct-email').value) {
      document.getElementById('acct-email').value = 'marketing@spacetechdubai.com';
    }
    if (!document.getElementById('acct-smtp-user').value) {
      document.getElementById('acct-smtp-user').value =
        document.getElementById('acct-email').value || 'marketing@spacetechdubai.com';
    }
    document.getElementById('acct-smtp-host').value = 'smtp.rediffmailpro.com';
    document.getElementById('acct-smtp-port').value = '465';
    document.getElementById('acct-smtp-secure').value = 'true';
    document.getElementById('acct-inbound-proto').value = 'imap';
    document.getElementById('acct-inbound-host').value = 'imap.rediffmailpro.com';
    document.getElementById('acct-inbound-port').value = '993';
    document.getElementById('acct-inbound-secure').value = 'true';
  } else {
    if (!document.getElementById('acct-label').value) {
      document.getElementById('acct-label').value = 'Rediffmail (acetech.9090@rediffmail.com)';
    }
    if (!document.getElementById('acct-email').value) {
      document.getElementById('acct-email').value = 'acetech.9090@rediffmail.com';
    }
    if (!document.getElementById('acct-smtp-user').value) {
      document.getElementById('acct-smtp-user').value =
        document.getElementById('acct-email').value || 'acetech.9090@rediffmail.com';
    }
    document.getElementById('acct-smtp-host').value = 'smtp.rediffmail.com';
    document.getElementById('acct-smtp-port').value = '465';
    document.getElementById('acct-smtp-secure').value = 'true';
    document.getElementById('acct-inbound-proto').value = 'pop3';
    document.getElementById('acct-inbound-host').value = 'pop.rediffmail.com';
    document.getElementById('acct-inbound-port').value = '995';
    document.getElementById('acct-inbound-secure').value = 'true';
  }
}

function openAccountEditor(acct = null, presetMode = null) {
  document.getElementById('account-form').reset();
  document.getElementById('acct-smtp-user').dataset.edited = '';
  document.getElementById('acct-error').classList.add('hidden');
  document.getElementById('acct-id').value = acct ? String(acct.id) : '';
  document.getElementById('acct-editor-title').textContent = acct
    ? `Edit: ${acct.label}`
    : { 'rediff-pro': 'Add a Rediffmail Pro account', rediff: 'Add a Rediffmail Free account' }[presetMode] || 'Add another email account';
  document.getElementById('acct-pass-status').textContent = acct?.has_password ? '(Saved)' : '';
  document.getElementById('acct-app-pass-status').textContent = acct?.has_password ? '(Saved)' : '';

  if (acct) {
    document.getElementById('acct-label').value = acct.label || '';
    document.getElementById('acct-provider-type').value = acct.provider_type || 'smtp_pop3';
    document.getElementById('acct-email').value = acct.email || '';
    document.getElementById('acct-sender-name').value = acct.sender_name || '';
    document.getElementById('acct-smtp-host').value = acct.smtp_host || '';
    document.getElementById('acct-smtp-port').value = String(acct.smtp_port || 465);
    document.getElementById('acct-smtp-secure').value = acct.smtp_secure ? 'true' : 'false';
    document.getElementById('acct-smtp-user').value = acct.smtp_user || acct.email || '';
    document.getElementById('acct-inbound-proto').value = acct.inbound_protocol || 'imap';
    document.getElementById('acct-inbound-host').value = acct.inbound_host || '';
    document.getElementById('acct-inbound-port').value = String(acct.inbound_port || 993);
    document.getElementById('acct-inbound-secure').value = acct.inbound_secure ? 'true' : 'false';
  } else if (presetMode === 'rediff-pro') {
    applyRediffPreset(true);
  } else if (presetMode === 'rediff') {
    applyRediffPreset(false);
  }
  toggleAccountProviderFields();
  const win = document.getElementById('account-window');
  win.classList.remove('hidden');
  win.querySelector('.user-window-body').scrollTop = 0;
  document.getElementById('acct-label').focus();
}

const closeAccountWindow = () => document.getElementById('account-window').classList.add('hidden');

// The window for adding several Gmail accounts at once. Each one is saved and tested on its own,
// so a wrong app password on one does not hold up the others.
let gmailRowCount = 0;

function addGmailRow() {
  const n = ++gmailRowCount;
  const row = document.createElement('div');
  row.className = 'gmail-row';
  row.setAttribute('role', 'group');
  row.innerHTML = `
    <div class="gmail-row-head">
      <strong></strong>
      <button type="button" class="btn-link gmail-remove">Remove</button>
    </div>
    <div class="form-row-2">
      <div class="field"><label for="gm-email-${n}">Gmail address</label><input type="email" id="gm-email-${n}" data-key="email" placeholder="name@gmail.com" /></div>
      <div class="field"><label for="gm-pass-${n}">App password (16 letters)</label><input type="password" id="gm-pass-${n}" data-key="password" placeholder="xxxx xxxx xxxx xxxx" autocomplete="new-password" /></div>
    </div>
    <div class="field"><label for="gm-name-${n}">Name people see (optional)</label><input type="text" id="gm-name-${n}" data-key="sender_name" placeholder="Sales team" /></div>
    <div class="gmail-status" aria-live="polite"></div>`;
  document.getElementById('gmail-rows').append(row);
  numberGmailRows();
  row.querySelector('input').focus();
}

const gmailRows = () => [...document.querySelectorAll('.gmail-row')];

function numberGmailRows() {
  const rows = gmailRows();
  rows.forEach((row, i) => {
    row.querySelector('strong').textContent = `Account ${i + 1}`;
    row.setAttribute('aria-label', `Account ${i + 1}`);
    // A saved account is removed from the Settings list, not from here.
    row.querySelector('.gmail-remove').classList.toggle('hidden', rows.length === 1 || Boolean(row.dataset.id));
  });
}

function setGmailStatus(row, kind, text) {
  row.dataset.state = kind;
  row.querySelector('.gmail-status').textContent = text;
}

function openGmailWindow() {
  document.getElementById('gmail-rows').innerHTML = '';
  document.getElementById('gmail-cancel').textContent = 'Cancel';
  document.getElementById('gmail-window').classList.remove('hidden');
  addGmailRow();
}

function closeGmailWindow() {
  document.getElementById('gmail-window').classList.add('hidden');
  document.getElementById('gmail-rows').innerHTML = '';
}

function readGmailRow(row) {
  const value = (key) => row.querySelector(`[data-key=${key}]`).value.trim();
  return { email: value('email').toLowerCase(), password: value('password').replace(/\s+/g, ''), sender_name: value('sender_name') };
}

// What is wrong with a row, or '' when it can be saved.
function gmailRowProblem(row, earlier) {
  const { email, password } = readGmailRow(row);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Enter the full Gmail address.';
  if (earlier.includes(email)) return 'This address is in the list twice.';
  if (state.accounts.some((a) => a.id !== Number(row.dataset.id) && (a.email || '').toLowerCase() === email)) {
    return 'This address is already added. Close this window and use Edit on that account.';
  }
  if (!/^[a-z]{16}$/i.test(password)) return 'The app password is 16 letters. Your normal Gmail password does not work here.';
  return '';
}

async function saveGmailRow(row) {
  const { email, password, sender_name } = readGmailRow(row);
  setGmailStatus(row, 'busy', 'Saving and testing…');
  try {
    const id = row.dataset.id;
    const saved = await api(id ? `/api/accounts/${id}` : '/api/accounts', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({ label: `Gmail (${email})`, provider_type: 'app_password', email, password, sender_name })
    });
    row.dataset.id = saved.id;
  } catch (err) {
    setGmailStatus(row, 'error', `Not saved: ${err.message}`);
    return;
  }
  try {
    await api(`/api/accounts/${row.dataset.id}/test`, { method: 'POST' });
    setGmailStatus(row, 'done', 'Saved and connected.');
  } catch (err) {
    const refused = /\b53[45]\b|invalid login|not accepted|authenticat|credentials/i.test(err.message);
    setGmailStatus(
      row,
      'error',
      `Saved, but not connected. ${refused ? 'Gmail did not accept this address and app password. Correct them and try again.' : err.message}`
    );
  }
}

async function saveGmailWindow() {
  const waiting = gmailRows().filter((row) => row.dataset.state !== 'done');
  const earlier = gmailRows().filter((row) => row.dataset.state === 'done').map((row) => readGmailRow(row).email);
  let firstWrong = null;
  for (const row of waiting) {
    const problem = gmailRowProblem(row, earlier);
    setGmailStatus(row, problem ? 'error' : '', problem);
    if (problem) firstWrong ??= row;
    earlier.push(readGmailRow(row).email);
  }
  if (firstWrong) {
    firstWrong.scrollIntoView({ block: 'nearest' });
    firstWrong.querySelector('input').focus();
    return;
  }

  const form = document.getElementById('gmail-form');
  const controls = [...form.querySelectorAll('input, button')];
  form.dataset.busy = '1';
  controls.forEach((el) => (el.disabled = true));
  try {
    for (const row of waiting) await saveGmailRow(row);
  } finally {
    delete form.dataset.busy;
    controls.forEach((el) => (el.disabled = false));
  }
  if (!state.user) return; // the session ended meanwhile

  await loadSettings();
  const left = gmailRows().filter((row) => row.dataset.state !== 'done').length;
  if (!left) {
    closeGmailWindow();
    toast(`${waiting.length} Gmail account${waiting.length === 1 ? '' : 's'} connected. Choose who may use ${waiting.length === 1 ? 'it' : 'them'} under Users.`, 'success');
    return;
  }
  for (const row of gmailRows()) {
    if (row.dataset.state === 'done') row.querySelectorAll('input').forEach((el) => (el.disabled = true));
  }
  document.getElementById('gmail-cancel').textContent = 'Close';
  numberGmailRows();
}

function bindGmailEvents() {
  document.getElementById('btn-add-gmail-accounts').addEventListener('click', openGmailWindow);
  document.getElementById('gmail-add-row').addEventListener('click', addGmailRow);
  document.getElementById('gmail-cancel').addEventListener('click', closeGmailWindow);
  document.getElementById('gmail-rows').addEventListener('click', (e) => {
    if (!e.target.closest('.gmail-remove')) return;
    e.target.closest('.gmail-row').remove();
    numberGmailRows();
  });
  document.getElementById('gmail-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveGmailWindow().catch((err) => toast(err.message, 'error'));
  });
  document.getElementById('gmail-window').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.getElementById('gmail-form').dataset.busy) closeGmailWindow();
  });
}

window.editSenderAccount = function (id) {
  const acct = state.accounts.find((a) => a.id === id);
  if (acct) openAccountEditor(acct, false);
};

window.setDefaultAccount = async function (id) {
  await api(`/api/accounts/${id}/default`, { method: 'POST' });
  toast('Default sender account updated!', 'success');
  loadSettings();
};

// Checking a mailbox can take a few seconds: the button shows a spinner and can't be clicked until it is done.
async function runConnectionTest(btn, url) {
  btn.setAttribute('aria-busy', 'true');
  try {
    const res = await withBusy(btn, 'Testing…', () => api(url, { method: 'POST' }));
    toast(res.message, 'success');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.removeAttribute('aria-busy');
  }
}

window.testSenderAccount = (id, btn) => runConnectionTest(btn, `/api/accounts/${id}/test`);

window.connectAccountGoogle = async function (id) {
  try {
    const { url } = await api(`/api/accounts/${id}/auth/google`);
    window.location.href = url;
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.connectAccountMicrosoft = async function (id) {
  try {
    const { url } = await api(`/api/accounts/${id}/auth/microsoft`);
    window.location.href = url;
  } catch (err) {
    toast(err.message, 'error');
  }
};

window.deleteSenderAccount = async function (id) {
  if (!(await confirmDialog({ title: 'Remove this email account?', body: '<p>No user will be able to send from it any more, and unfinished sends from it stop.</p>', confirmText: 'Remove account', danger: true }))) return;
  await api(`/api/accounts/${id}`, { method: 'DELETE' });
  toast('Account removed.', 'info');
  loadSettings();
};

function toggleProviderSections(mode) {
  document.getElementById('section-app-password').style.display = mode === 'app_password' ? 'flex' : 'none';
}

async function syncRepliesNow() {
  const syncButtons = [
    document.getElementById('btn-global-sync'),
    document.getElementById('btn-replies-sync'),
    document.getElementById('btn-detail-sync')
  ].filter(Boolean);

  syncButtons.forEach((btn) => {
    btn.disabled = true;
    btn.dataset.origText = btn.textContent;
    btn.textContent = '↻ Checking…';
  });

  try {
    const res = await api('/api/replies/sync', { method: 'POST' });
    if (res.syncedAt) {
      document.getElementById('last-sync-label').textContent = `Replies checked ${fmtDate(res.syncedAt)}`;
    }
    if (res.note) toast(res.note, 'info');
    else toast(res.newReplies ? `You have ${res.newReplies} new ${res.newReplies === 1 ? 'reply' : 'replies'}!` : 'No new replies right now.', res.newReplies ? 'success' : 'info');

    // Always refresh unread badge + current active view
    await loadDashboard();
    if (state.view === 'replies') await loadReplies();
    if (state.view === 'campaigns') await loadCampaigns();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    syncButtons.forEach((btn) => {
      btn.disabled = false;
      if (btn.dataset.origText) btn.textContent = btn.dataset.origText;
    });
  }
}

// ---------------- Event Listeners ----------------
function initApp() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.view === 'campaigns') {
        state.selectedCampaignId = null;
        document.getElementById('campaigns-list-card').classList.remove('hidden');
        document.getElementById('campaign-detail-card').classList.add('hidden');
      }
      setView(btn.dataset.view);
    });
  });

  document.querySelectorAll('[data-goto]').forEach((el) => {
    el.addEventListener('click', () => setView(el.dataset.goto));
  });

  document.getElementById('btn-new-template-top').addEventListener('click', () => openTemplateWindow());
  document.getElementById('templates-list').addEventListener('click', (e) => {
    const id = Number(e.target.closest('.template-card')?.dataset.id);
    const tpl = state.templates.find((t) => t.id === id);
    if (tpl) openTemplateWindow(tpl);
  });
  document.getElementById('btn-tpl-back').addEventListener('click', leaveTemplateWindow);
  document.addEventListener('keydown', (e) => {
    const isOpen = (id) => !document.getElementById(id).classList.contains('hidden');
    if (e.key === 'Escape' && isOpen('template-window') && !isOpen('modal-backdrop')) leaveTemplateWindow();
  });

  document.getElementById('btn-global-sync').addEventListener('click', syncRepliesNow);
  document.getElementById('btn-replies-sync').addEventListener('click', syncRepliesNow);
  document.getElementById('btn-detail-sync').addEventListener('click', syncRepliesNow);

  // Template editor events
  document.getElementById('tpl-subject').addEventListener('focus', () => {
    state.lastTplFocus = 'subject';
  });
  document.getElementById('tpl-editor').addEventListener('focus', () => {
    state.lastTplFocus = 'editor';
  });
  document.getElementById('tpl-subject').addEventListener('input', queueTemplatePreview);
  document.getElementById('tpl-editor').addEventListener('input', queueTemplatePreview);

  document.querySelectorAll('#tpl-toolbar .tb-btn[data-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('tpl-editor').focus();
      document.execCommand(btn.dataset.cmd, false, null);
      updateTemplatePreview();
    });
  });

  document.getElementById('btn-tpl-link').addEventListener('click', () => {
    const url = prompt('Enter website URL (e.g., https://spacetechdubai.com):', 'https://');
    if (!url) return;
    document.getElementById('tpl-editor').focus();
    document.execCommand('createLink', false, url);
    updateTemplatePreview();
  });

  document.querySelectorAll('.chip[data-insert]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const token = chip.dataset.insert;
      if (state.lastTplFocus === 'subject') {
        const subj = document.getElementById('tpl-subject');
        const start = subj.selectionStart ?? subj.value.length;
        const end = subj.selectionEnd ?? subj.value.length;
        subj.value = subj.value.slice(0, start) + token + subj.value.slice(end);
        subj.focus();
      } else {
        const ed = document.getElementById('tpl-editor');
        ed.focus();
        document.execCommand('insertText', false, token);
      }
      updateTemplatePreview();
    });
  });

  async function handleTemplateFiles(files) {
    if (!files?.length) return;
    try {
      const uploaded = await uploadFilesToServer(files);
      state.templateAttachments.push(...uploaded);
      renderAttachmentChips('tpl-attachments-list', state.templateAttachments, 'removeTemplateAttachment');
      updateTemplatePreview();
      toast(`Attached ${uploaded.length} file(s).`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  document.getElementById('tpl-attachment-input').addEventListener('change', async (e) => {
    await handleTemplateFiles(e.target.files);
    e.target.value = '';
  });
  bindAttachmentDropzone('tpl-attachments-dropzone', 'tpl-attachment-input', handleTemplateFiles);

  document.getElementById('template-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const isNew = !document.getElementById('tpl-id').value;
    await withBusy(document.getElementById('btn-tpl-save'), 'Saving…', async () => {
      try {
        const saved = await saveTemplate();
        closeTemplateWindow();
        toast(isNew ? 'Template created.' : 'Changes saved.', 'success');
        await loadTemplates(saved.id);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  document.getElementById('btn-tpl-duplicate').addEventListener('click', async () => {
    if (templateHasChanges()) return toast('Save your changes first, then duplicate.', 'info');
    try {
      const copy = await api(`/api/templates/${document.getElementById('tpl-id').value}/duplicate`, { method: 'POST' });
      await loadTemplates();
      openTemplateWindow(copy);
      toast('This is the copy. You can change it now.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('btn-tpl-delete').addEventListener('click', async () => {
    const id = document.getElementById('tpl-id').value;
    if (!(await confirmDialog({ title: 'Delete this template?', body: '<p>Campaigns you already sent are not affected.</p>', confirmText: 'Delete template', danger: true }))) return;
    try {
      await api(`/api/templates/${id}`, { method: 'DELETE' });
      closeTemplateWindow();
      toast('Template deleted.', 'info');
      await loadTemplates();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('btn-use-template-campaign').addEventListener('click', async () => {
    if (!document.getElementById('template-form').reportValidity()) return;
    try {
      let id = document.getElementById('tpl-id').value;
      if (!id || templateHasChanges()) id = (await saveTemplate()).id;
      closeTemplateWindow();
      setView('compose');
      showComposeStep(1, { focus: false });
      await loadComposeData();
      document.getElementById('camp-template').value = id;
      syncComposeAttachmentsFromTemplate();
      renderComposePreview();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Home events
  document.getElementById('activity-search').addEventListener('input', renderRecentActivity);
  document.getElementById('quick-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('quick-send-input');
    if (!input.value.includes('@')) {
      input.focus();
      return toast('Add at least one valid recipient email address.', 'error');
    }
    document.getElementById('camp-recipients-input').value = input.value.trim();
    input.value = '';
    showComposeStep(1, { focus: false });
    setView('compose');
  });

  // Compose events
  showComposeStep(1, { focus: false });
  document.querySelectorAll('#compose-wizard .wizard-tab').forEach((tab) => {
    tab.addEventListener('click', () => showComposeStep(Number(tab.dataset.step)));
  });
  document.getElementById('btn-compose-back').addEventListener('click', () => showComposeStep(state.composeStep - 1));
  document.getElementById('btn-preview-prev').addEventListener('click', () => stepPreviewPerson(-1));
  document.getElementById('btn-preview-next').addEventListener('click', () => stepPreviewPerson(1));
  document.getElementById('camp-recipients-input').addEventListener('input', parseRecipientTextarea);
  document.getElementById('camp-template').addEventListener('change', () => {
    syncComposeAttachmentsFromTemplate();
    renderComposePreview();
  });
  document.getElementById('camp-sender-account').addEventListener('change', renderComposePreview);
  ['camp-cc', 'camp-bcc', 'camp-reply-to'].forEach((id) => {
    document.getElementById(id).addEventListener('input', renderComposePreview);
  });
  async function handleCampaignFiles(files) {
    if (!files?.length) return;
    try {
      const uploaded = await uploadFilesToServer(files);
      state.composeAttachments.push(...uploaded);
      renderAttachmentChips('camp-attachments-list', state.composeAttachments, 'removeComposeAttachment');
      renderComposePreview();
      toast(`Attached ${uploaded.length} file(s).`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  document.getElementById('camp-attachment-input').addEventListener('change', async (e) => {
    await handleCampaignFiles(e.target.files);
    e.target.value = '';
  });
  bindAttachmentDropzone('camp-attachments-dropzone', 'camp-attachment-input', handleCampaignFiles);
  document.getElementById('compose-preview-select').addEventListener('change', renderComposePreview);

  document.getElementById('camp-csv-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const csv = await readCsvFile(file);
      const res = await api('/api/contacts/import-csv', {
        method: 'POST',
        body: JSON.stringify({ csv, saveToContacts: false })
      });
      state.composeRecipients = res.recipients;
      document.getElementById('camp-recipients-input').value = res.recipients
        .map((r) => [r.email, r.name, r.company, r.role].filter(Boolean).join(', '))
        .join('\n');
      renderComposePreview();
      toast(`${res.count} recipients from CSV.`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
    e.target.value = '';
  });

  const contactPicker = document.getElementById('compose-contact-picker');
  const closeContactPicker = () => {
    contactPicker.classList.add('hidden');
    document.getElementById(state.pickerForMail ? 'btn-mail-pick' : 'btn-toggle-contact-picker').focus();
  };

  // Mail goes to one person, so there a click picks them and closes the window.
  const openContactPicker = async (forMail) => {
    try {
      state.contacts = await api('/api/contacts');
    } catch (err) {
      return toast(err.message, 'error');
    }
    const search = document.getElementById('compose-picker-search');
    search.value = '';
    state.pickerForMail = forMail;
    document.getElementById('picker-multi-actions').classList.toggle('hidden', forMail);
    document.getElementById('btn-apply-picked-contacts').classList.toggle('hidden', forMail);
    document.getElementById('contact-picker-title').textContent = forMail ? 'Who is this mail for?' : 'Pick from contacts';
    state.pickerSelectedIds.clear();
    renderComposeContactPicker();
    contactPicker.classList.remove('hidden');
    search.focus();
  };
  window.pickMailContact = (id) => {
    document.getElementById('mail-to').value = state.contacts.find((c) => c.id === id)?.email || '';
    closeContactPicker();
    document.getElementById(document.getElementById('mail-subject').value ? 'mail-editor' : 'mail-subject').focus();
  };
  document.getElementById('btn-toggle-contact-picker').addEventListener('click', () => openContactPicker(false));
  document.getElementById('btn-mail-pick').addEventListener('click', () => openContactPicker(true));
  bindMailEvents();

  document.getElementById('btn-picker-close').addEventListener('click', closeContactPicker);
  document.getElementById('btn-picker-cancel').addEventListener('click', closeContactPicker);
  contactPicker.addEventListener('mousedown', (e) => {
    if (e.target === contactPicker) closeContactPicker();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !contactPicker.classList.contains('hidden')) closeContactPicker();
  });

  document.getElementById('compose-picker-search').addEventListener('input', renderComposeContactPicker);

  document.getElementById('btn-picker-select-all').addEventListener('click', () => {
    const q = (document.getElementById('compose-picker-search')?.value || '').trim().toLowerCase();
    for (const c of state.contacts) {
      if (
        !q ||
        (c.email || '').toLowerCase().includes(q) ||
        (c.name || '').toLowerCase().includes(q) ||
        (c.company || '').toLowerCase().includes(q)
      ) {
        state.pickerSelectedIds.add(c.id);
      }
    }
    renderComposeContactPicker();
  });

  document.getElementById('btn-picker-clear').addEventListener('click', () => {
    state.pickerSelectedIds.clear();
    renderComposeContactPicker();
  });

  document.getElementById('btn-apply-picked-contacts').addEventListener('click', () => {
    const picked = state.contacts.filter((c) => state.pickerSelectedIds.has(c.id));
    if (!picked.length) return toast('Check at least one contact first.', 'info');
    const existingRaw = document.getElementById('camp-recipients-input').value.trim();
    const pickedLines = picked.map(contactToRecipientLine).join('\n');
    document.getElementById('camp-recipients-input').value = existingRaw ? `${existingRaw}\n${pickedLines}` : pickedLines;
    parseRecipientTextarea();
    closeContactPicker();
    toast(`Added ${picked.length} selected contact(s).`, 'success');
  });

  document.getElementById('btn-load-saved-contacts').addEventListener('click', async () => {
    const contacts = await api('/api/contacts');
    if (!contacts.length) return toast('No saved contacts found.', 'info');
    document.getElementById('camp-recipients-input').value = contacts.map(contactToRecipientLine).join('\n');
    parseRecipientTextarea();
    toast(`${contacts.length} saved contacts.`, 'success');
  });

  document.getElementById('campaign-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    // Next (or Enter) checks this step and moves on. Only the last step sends, and it checks all of them.
    const { composeStep } = state;
    if (composeStep < COMPOSE_LAST_STEP) {
      if (composeStepsReady(composeStep, composeStep)) showComposeStep(composeStep + 1);
      return;
    }
    if (!composeStepsReady(1, COMPOSE_LAST_STEP)) return;
    const startNow = document.getElementById('camp-start-now').value === 'true';
    const senderSel = document.getElementById('camp-sender-account');
    const senderText = senderSel.options[senderSel.selectedIndex]?.textContent || 'your account';
    const isPractice = /practice|demo/i.test(senderText);
    const delaySecPreview = Number(document.getElementById('camp-delay-sec').value || 0);
    const mins = Math.ceil((state.composeRecipients.length * delaySecPreview) / 60);
    const count = state.composeRecipients.length;
    const confirmed = await confirmDialog({
      title: startNow ? `Send to ${count} ${count === 1 ? 'person' : 'people'}?` : 'Save this for later?',
      body: `<ul class="confirm-list">
          <li><strong>From:</strong> ${escapeHtml(senderText)}</li>
          <li><strong>Email:</strong> ${escapeHtml(document.getElementById('camp-template').selectedOptions[0]?.textContent || '')}</li>
          <li><strong>People:</strong> ${count}</li>
          ${startNow && mins > 1 ? `<li><strong>Takes about:</strong> ${mins} minutes (one email every ${delaySecPreview} seconds)</li>` : ''}
          ${state.lastOpenTracking === false && startNow ? '<li class="warn">Open tracking is off, so you won’t see who opens these emails. Your administrator can turn it on.</li>' : ''}
        </ul>
        <p>${isPractice ? 'This is practice mode — no real emails will be sent.' : startNow ? '<strong>Real emails will be sent and can’t be taken back.</strong>' : 'Nothing will be sent until you start it.'}</p>`,
      confirmText: startNow ? 'Yes, send now' : 'Save'
    });
    if (!confirmed) return;
    const submitBtn = document.getElementById('btn-compose-send');
    await withBusy(submitBtn, 'Working…', async () => { try {
      const delaySec = Number(document.getElementById('camp-delay-sec').value || 2.5);
      const created = await api('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('camp-name').value,
          template_id: Number(document.getElementById('camp-template').value),
          sender_account_id: document.getElementById('camp-sender-account').value
            ? Number(document.getElementById('camp-sender-account').value)
            : undefined,
          cc: document.getElementById('camp-cc').value,
          bcc: document.getElementById('camp-bcc').value,
          reply_to: document.getElementById('camp-reply-to').value,
          attachments: state.composeAttachments,
          delay_ms: Math.round(delaySec * 1000),
          recipients: state.composeRecipients,
          start_immediately: document.getElementById('camp-start-now').value === 'true'
        })
      });
      toast(startNow ? 'Sending has started. You can watch the progress here.' : 'Saved. Open it from “Sent & Results” when you’re ready.', 'success');
      document.getElementById('camp-name').value = '';
      document.getElementById('camp-cc').value = '';
      document.getElementById('camp-bcc').value = '';
      document.getElementById('camp-reply-to').value = '';
      showComposeStep(1, { focus: false });
      openCampaignDetail(created.id);
    } catch (err) {
      toast(err.message, 'error');
    } });
  });

  // Campaign detail events
  document.getElementById('btn-back-campaigns').addEventListener('click', () => {
    state.selectedCampaignId = null;
    updateUrlView('campaigns', null);
    document.getElementById('campaign-detail-card').classList.add('hidden');
    document.getElementById('campaigns-list-card').classList.remove('hidden');
    loadCampaigns();
  });

  document.getElementById('btn-detail-pause').addEventListener('click', async () => {
    await api(`/api/campaigns/${state.selectedCampaignId}/pause`, { method: 'POST' });
    toast('Paused. Press Resume when you want to continue.', 'info');
    refreshCampaignDetail();
  });

  document.getElementById('btn-detail-resume').addEventListener('click', async () => {
    await api(`/api/campaigns/${state.selectedCampaignId}/start`, { method: 'POST' });
    toast('Sending resumed.', 'success');
    refreshCampaignDetail();
  });

  document.querySelectorAll('#detail-status-filters .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('#detail-status-filters .pill').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.detailFilter = pill.dataset.status;
      renderDetailRecipients();
    });
  });

  document.getElementById('detail-search').addEventListener('input', (e) => {
    state.detailSearch = e.target.value;
    renderDetailRecipients();
  });

  // Replies search
  document.getElementById('replies-search').addEventListener('input', loadReplies);

  bindExportEvents();

  // Contacts events
  document.getElementById('contacts-search').addEventListener('input', renderContactsTable);
  document.getElementById('contacts-select-all').addEventListener('change', (e) => {
    const checked = e.target.checked;
    document.querySelectorAll('#contacts-table-body .contact-check').forEach((cb) => {
      const id = Number(cb.dataset.id);
      if (checked) state.selectedContactIds.add(id);
      else state.selectedContactIds.delete(id);
    });
    renderContactsTable();
  });
  document.getElementById('btn-send-selected-contacts').addEventListener('click', () => {
    const selected = state.contacts.filter((c) => state.selectedContactIds.has(c.id));
    sendToContactsList(
      selected,
      selected.length === 1 ? `Direct: ${selected[0].name || selected[0].email}` : `Selected Contacts (${selected.length})`
    );
  });
  document.getElementById('btn-new-contact').addEventListener('click', () => openContactWindow());
  document.getElementById('btn-cancel-contact').addEventListener('click', closeContactWindow);
  document.getElementById('contact-ways').addEventListener('click', (e) => {
    const way = e.target.closest('button')?.dataset.way;
    if (way) showContactWay(way);
  });
  document.getElementById('contact-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const save = document.getElementById('btn-save-contact');
    if (!save.disabled) await withBusy(save, 'Saving…', saveContactWindow);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeContactWindow();
  });
  const csvInput = document.getElementById('contacts-csv-upload');
  csvInput.addEventListener('click', (e) => e.stopPropagation());
  csvInput.addEventListener('change', async () => {
    await pickCsvContacts(csvInput.files);
    csvInput.value = '';
  });
  bindAttachmentDropzone('contacts-csv-dropzone', 'contacts-csv-upload', pickCsvContacts);

  // Sender Accounts events
  bindGmailEvents();
  document.getElementById('btn-add-rediff-pro-account').addEventListener('click', () => openAccountEditor(null, 'rediff-pro'));
  document.getElementById('btn-add-rediff-account').addEventListener('click', () => openAccountEditor(null, 'rediff'));
  document.getElementById('btn-add-other-account').addEventListener('click', () => openAccountEditor(null, null));
  document.getElementById('btn-cancel-account').addEventListener('click', closeAccountWindow);
  document.getElementById('account-window').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAccountWindow();
  });
  document.getElementById('acct-provider-type').addEventListener('change', toggleAccountProviderFields);
  document.getElementById('acct-smtp-secure').addEventListener('change', (e) => {
    const portEl = document.getElementById('acct-smtp-port');
    if (e.target.value === 'true' && portEl.value === '587') portEl.value = '465';
    if (e.target.value === 'false' && portEl.value === '465') portEl.value = '587';
  });
  document.getElementById('acct-inbound-proto').addEventListener('change', (e) => {
    const portEl = document.getElementById('acct-inbound-port');
    const hostEl = document.getElementById('acct-inbound-host');
    if (e.target.value === 'pop3') {
      if (portEl.value === '993') portEl.value = '995';
      if (hostEl.value.startsWith('imap.')) hostEl.value = hostEl.value.replace('imap.', 'pop.');
    } else {
      if (portEl.value === '995') portEl.value = '993';
      if (hostEl.value.startsWith('pop.')) hostEl.value = hostEl.value.replace('pop.', 'imap.');
    }
  });
  document.getElementById('acct-email').addEventListener('input', (e) => {
    const smtpUser = document.getElementById('acct-smtp-user');
    if (!smtpUser.dataset.edited) smtpUser.value = e.target.value;
  });
  document.getElementById('acct-smtp-user').addEventListener('input', (e) => {
    e.target.dataset.edited = e.target.value ? '1' : '';
  });

  document.getElementById('account-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('acct-id').value;
    const providerType = document.getElementById('acct-provider-type').value;
    const payload = {
      label: document.getElementById('acct-label').value,
      provider_type: providerType,
      email: document.getElementById('acct-email').value,
      sender_name: document.getElementById('acct-sender-name').value,
      smtp_host: document.getElementById('acct-smtp-host').value,
      smtp_port: Number(document.getElementById('acct-smtp-port').value || 587),
      smtp_secure: document.getElementById('acct-smtp-secure').value === 'true',
      smtp_user: document.getElementById('acct-smtp-user').value,
      password:
        providerType === 'app_password'
          ? document.getElementById('acct-app-password').value
          : document.getElementById('acct-password').value,
      inbound_protocol: document.getElementById('acct-inbound-proto').value,
      inbound_host: document.getElementById('acct-inbound-host').value,
      inbound_port: Number(document.getElementById('acct-inbound-port').value || 995),
      inbound_secure: document.getElementById('acct-inbound-secure').value === 'true'
    };

    const errorBox = document.getElementById('acct-error');
    errorBox.classList.add('hidden');
    try {
      await withBusy(document.getElementById('btn-save-account'), 'Saving…', () =>
        api(id ? `/api/accounts/${id}` : '/api/accounts', { method: id ? 'PUT' : 'POST', body: JSON.stringify(payload) })
      );
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.classList.remove('hidden');
      errorBox.scrollIntoView({ block: 'nearest' });
      return;
    }
    closeAccountWindow();
    toast('Sender account saved!', 'success');
    loadSettings();
  });

  // Settings events
  document.querySelectorAll('input[name="provider_mode"]').forEach((r) => {
    r.addEventListener('change', () => toggleProviderSections(r.value));
  });

  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const mode = document.querySelector('input[name="provider_mode"]:checked')?.value || 'demo';
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        provider_mode: mode,
        gmail_user: document.getElementById('set-gmail-user').value,
        sender_name: document.getElementById('set-sender-name').value,
        gmail_app_password: document.getElementById('set-app-password').value,
        google_client_id: document.getElementById('set-oauth-client-id').value,
        google_client_secret: document.getElementById('set-oauth-secret').value,
        google_redirect_uri: document.getElementById('set-oauth-redirect').value,
        auto_sync_minutes: document.getElementById('set-auto-sync').value,
        default_delay_ms: document.getElementById('set-default-delay').value
      })
    });
    toast('Settings saved!', 'success');
    loadSettings();
  });

  document.getElementById('btn-test-connection').addEventListener('click', (e) =>
    runConnectionTest(e.currentTarget, '/api/settings/test-connection')
  );

  document.getElementById('btn-connect-google').addEventListener('click', async () => {
    try {
      // Save OAuth client ID/secret first
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          google_client_id: document.getElementById('set-oauth-client-id').value,
          google_client_secret: document.getElementById('set-oauth-secret').value,
          google_redirect_uri: document.getElementById('set-oauth-redirect').value
        })
      });
      const { url } = await api('/api/auth/google');
      window.location.href = url;
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('btn-disconnect-google').addEventListener('click', async () => {
    await api('/api/auth/google/disconnect', { method: 'POST' });
    toast('Disconnected Google account.', 'info');
    loadSettings();
  });

  // Drawer close
  document.getElementById('btn-close-drawer').addEventListener('click', () => {
    document.getElementById('thread-drawer-backdrop').classList.add('hidden');
  });
  document.getElementById('thread-drawer-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'thread-drawer-backdrop') {
      document.getElementById('thread-drawer-backdrop').classList.add('hidden');
    }
  });

  // Live refresh polling when a campaign is running
  setInterval(() => {
    if (!state.user || document.hidden) return;
    if (state.view === 'campaigns' && state.selectedCampaignId && state.campaignDetail?.campaign?.status === 'running') {
      refreshCampaignDetail();
    } else if (state.view === 'campaigns' && state.campaigns.some((c) => c.status === 'running')) {
      loadCampaigns();
    } else if (state.view === 'dashboard') {
      loadDashboard();
    }
  }, 2500);

  // Check URL params for OAuth return or preserved active view
  const params = new URLSearchParams(window.location.search);
  if (params.get('oauth') === 'connected') {
    toast('Google Gmail API connected successfully!', 'success');
    setView('settings');
  } else if (params.get('oauth') === 'microsoft_connected') {
    toast('Microsoft Outlook Graph API connected successfully!', 'success');
    setView('settings');
  } else if (params.get('oauth_error')) {
    toast(`OAuth error: ${params.get('oauth_error')}`, 'error');
    setView('settings');
  } else {
    const requestedView = params.get('view') || localStorage.getItem('mailpulse_view') || homeView();
    const campaignParam = Number(params.get('campaign'));
    if (requestedView === 'campaigns' && campaignParam && canOpen('campaigns')) {
      openCampaignDetail(campaignParam);
    } else {
      setView(requestedView);
    }
  }

  // ---- Open tracking address
  document.getElementById('tracking-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ public_base_url: document.getElementById('set-public-url').value })
      });
      await loadSettings();
      if (state.settings?.open_tracking?.enabled) toast('Open tracking is on for emails you send from now on.', 'success');
      else toast('Saved, but this address can’t be reached from the internet, so tracking stays off. Use a public address (not localhost).', 'error');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // ---- Change password
  document.getElementById('password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/session/password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: document.getElementById('pw-current').value,
          new_password: document.getElementById('pw-new').value
        })
      });
      e.target.reset();
      toast('Password updated. Other devices were signed out.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  bindAdminEvents();
  bindProfileEvents();

  // Fills in the status box and the number of new replies when another page opens first.
  if (state.user.role === 'user' && state.view !== 'dashboard') loadDashboard();
}

document.addEventListener('DOMContentLoaded', () => {
  bindAuthEvents();
  bootAuth();
});
