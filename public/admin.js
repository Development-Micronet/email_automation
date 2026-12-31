// The administrator's pages (Dashboard, Users, Reports) and the Profile page. Uses the helpers in app.js.
const admin = { users: [], accounts: [], editing: null, page: 1, reportSeq: 0, person: '', tab: '', result: '', back: null };
const byId = (id) => document.getElementById(id);
const accountName = (a) => (a.email ? `${a.label} (${a.email})` : a.label);

const emptyRow = (columns, text) => `<tr><td colspan="${columns}" class="empty-note">${text}</td></tr>`;
const withPercent = (n, whole) => `${n} <span class="muted" style="display:inline">(${percent(n, whole)}%)</span>`;

function personCell(name, email, off = false) {
  return `<strong>${escapeHtml(name || email)}</strong>${off ? ' <span class="status-badge status-failed">Turned off</span>' : ''}<span class="muted">${escapeHtml(email)}</span>`;
}

function emailResult(e) {
  const [tone, text] = e.status === 'failed' ? ['failed', 'Not delivered']
    : e.reply_count > 0 ? ['replied', 'Replied']
    : e.open_count > 0 ? ['opened-by', 'Opened'] : ['sent', 'Sent'];
  return `<span class="status-badge status-${tone}">${text}</span>${e.practice ? ' <span class="muted">Practice</span>' : ''}`;
}

function sentToCell(e) {
  const copies = [e.cc && `Cc: ${e.cc}`, e.bcc && `Bcc: ${e.bcc}`].filter(Boolean).join(' · ');
  return `${escapeHtml(e.to_email)}${copies ? `<span class="muted">${escapeHtml(copies)}</span>` : ''}`;
}

const subjectCell = (e) => `<button type="button" class="btn-link" onclick="openEmailReport(${e.id})">${escapeHtml(e.subject || '(No subject)')}</button>`;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const userButton = (id, name) => `<button type="button" class="btn-link" onclick="showUserActivity(${id})">${escapeHtml(name)}</button>`;
const detailsList = (rows) =>
  `<dl class="email-details">${rows.filter(([, html]) => html).map(([name, html]) => `<dt>${name}</dt><dd>${html}</dd>`).join('')}</dl>`;

// Loads one report into the side panel. A slower answer to an earlier click is ignored.
let panelSeq = 0;
async function openPanel(url, render) {
  const seq = ++panelSeq;
  let data;
  try {
    data = await api(url);
  } catch (err) {
    return toast(err.message, 'error');
  }
  if (seq !== panelSeq) return;
  const { title, subtitle, body } = render(data);
  byId('drawer-title').textContent = title;
  byId('drawer-subtitle').textContent = subtitle;
  byId('drawer-body').innerHTML = body;
  byId('drawer-body').scrollTop = 0;
  byId('thread-drawer-backdrop').classList.remove('hidden');
  byId('btn-close-drawer').focus();
}

// One email in full: its details, the message itself, when it was opened and every reply.
function emailInFull(e) {
  const failed = e.status === 'failed';
  const details = [
    ['Sent by', userButton(e.user_id, e.user_name || e.user_email)],
    ['From', escapeHtml(e.from_email || 'Account removed')],
    ['To', escapeHtml(e.to_name && e.to_name !== e.to_email ? `${e.to_name} (${e.to_email})` : e.to_email)],
    ['Cc', escapeHtml(e.cc)],
    ['Bcc', escapeHtml(e.bcc)],
    ['Replies go to', escapeHtml(e.reply_to)],
    ['Sent as part of', e.campaign_size > 1 ? `${escapeHtml(e.campaign_name)} (${e.campaign_size} people)` : ''],
    ['Attachments', e.attachments
      .map((a, i) => a.available
        ? `<a class="btn-link" href="/api/reports/emails/${e.id}/attachments/${i}" target="_blank" rel="noopener">${escapeHtml(a.name)}</a> <span class="muted" style="display:inline">${formatBytes(a.size)}</span>`
        : `${escapeHtml(a.name)} <span class="muted" style="display:inline">(file no longer on the server)</span>`)
      .join('<br>')],
    ['Problem', escapeHtml(e.error_message)]
  ];

  return `
    ${detailsList(details)}
    <div class="thread-msg">
      <div class="thread-msg-head"><strong>${failed ? 'The email that wasn’t delivered' : 'The email'}</strong><span>${fmtDate(e.at)}</span></div>
      ${safeEmailFrame(e.body_html)}
    </div>
    ${failed ? '' : `<div class="open-info ${e.open_count ? 'was-opened' : ''}">${
      e.open_count
        ? `<strong>Opened ${plural(e.open_count, 'time', 'times')}</strong>${e.opened_at.length ? `: ${e.opened_at.map(fmtDate).join(' · ')}${e.open_count > e.opened_at.length ? ' and earlier' : ''}` : ''}`
        : 'Not opened yet (or their email app is blocking images).'
    }</div>`}
    ${failed && !e.replies.length ? '' : repliesHtml(e.replies, e.to_email)}`;
}

window.openEmailReport = (id) => openPanel(`/api/reports/emails/${id}`, (e) => ({
  title: e.subject || '(No subject)',
  subtitle: `To ${e.to_email} · ${plural(e.reply_count, 'reply', 'replies')}`,
  body: `<div>${emailResult(e)}</div>${emailInFull(e)}`
}));

function showPracticeNote(view, count) {
  view.querySelector('.practice-note').textContent = count
    ? `${count} practice ${count === 1 ? 'email is' : 'emails are'} not counted.`
    : '';
}

// ---------------- Dashboard ----------------
async function loadOverview() {
  let data;
  try {
    data = await api('/api/reports/overview');
  } catch (err) {
    return toast(err.message, 'error');
  }
  const { kpis: k } = data;
  const set = (id, text) => { byId(id).textContent = text; };
  set('ov-users', k.totalUsers);
  set('ov-users-meta', k.activeUsers === k.totalUsers ? 'All can sign in' : `${k.activeUsers} can sign in`);
  set('ov-sent', k.sent);
  set('ov-sent-meta', `${k.failed} not delivered`);
  set('ov-opened', k.opened);
  set('ov-opened-meta', data.openTracking ? 'Emails opened' : 'Tracking is off');
  set('ov-open-rate', `${k.openRate}%`);
  set('ov-replied', k.replied);
  set('ov-replied-meta', `${k.replies} ${k.replies === 1 ? 'reply' : 'replies'} in total`);
  set('ov-reply-rate', `${k.replyRate}%`);
  byId('ov-open-rate').classList.toggle('hidden', !k.sent || !data.openTracking);
  byId('ov-reply-rate').classList.toggle('hidden', !k.sent);

  const todo = [];
  if (!k.accounts) todo.push(['warn', 'No email account is connected yet, so nobody can send real emails.', 'settings', 'Connect one']);
  if (!k.totalUsers) todo.push(['info', 'You have no users yet. Add the people who will send emails.', 'users', 'Add users']);
  if (!data.openTracking && k.sent) todo.push(['warn', 'You can’t see who opens emails yet.', 'settings', 'Set it up']);
  byId('ov-todo').classList.toggle('hidden', !todo.length);
  byId('ov-todo').innerHTML = todo
    .map(([tone, text, view, cta]) => `<div class="insight insight-${tone}"><p>${text}</p><button type="button" onclick="setView('${view}')">${cta}</button></div>`)
    .join('');

  renderActivityChart(data.timeline, 'overview-chart');
  showPracticeNote(byId('view-overview'), data.practiceHidden);
  byId('ov-users-body').innerHTML = data.users.length
    ? data.users
        .map((u) => `
      <tr>
        <td>${userButton(u.id, u.name || u.email)}<span class="muted">${escapeHtml(u.email)}</span></td>
        <td>${u.sent}</td>
        <td>${withPercent(u.opened, u.sent)}</td>
        <td>${withPercent(u.replied, u.sent)}</td>
        <td>${u.failed}</td>
        <td>${fmtDate(u.last_sent_at)}</td>
      </tr>`)
        .join('')
    : emptyRow(6, 'No users yet.');
  byId('ov-recent-body').innerHTML = data.recent.length
    ? data.recent
        .map((e) => `
      <tr>
        <td>${userButton(e.user_id, e.user_name || e.user_email)}</td>
        <td class="wrap">${sentToCell(e)}</td>
        <td class="wrap">${subjectCell(e)}</td>
        <td>${emailResult(e)}</td>
        <td>${fmtDate(e.at)}</td>
      </tr>`)
        .join('')
    : emptyRow(5, 'Nothing sent yet.');
}

// Remembers where a user was opened from, for the Back button. Going from one user to another keeps the first place.
function rememberPlace() {
  if (state.view !== 'reports') admin.back = { view: state.view };
  else if (!admin.person) admin.back = { tab: admin.tab, page: admin.page, search: byId('rep-search').value, result: admin.result };
}

function leaveUser() {
  const { view, tab = 'users', page = 1, search = '', result = '' } = admin.back || {};
  Object.assign(admin, { person: '', back: null, tab, page, result });
  byId('rep-search').value = search;
  if (view) return setView(view);
  byId('rep-user').focus({ preventScroll: true });
  return refreshReports();
}

// From the Dashboard, whose numbers cover all time, so the report starts there too.
window.showUserActivity = (id) => {
  byId('thread-drawer-backdrop').classList.add('hidden');
  rememberPlace();
  if (state.view !== 'reports') {
    byId('rep-period').value = 'all';
    toggleCustomDates();
  }
  byId('rep-search').value = '';
  admin.person = String(id);
  admin.tab = '';
  admin.result = '';
  setView('reports');
};

// ---------------- Users ----------------
async function loadUsers() {
  try {
    [admin.users, admin.accounts] = await Promise.all([api('/api/users'), api('/api/accounts')]);
  } catch (err) {
    return toast(err.message, 'error');
  }
  const accounts = new Map(admin.accounts.map((a) => [a.id, a]));
  byId('users-table-body').innerHTML = admin.users
    .map((u) => {
      const isUser = u.role === 'user';
      const from = u.account_ids.map((id) => accounts.get(id)).filter(Boolean).map((a) => escapeHtml(a.email || a.label));
      return `
      <tr>
        <td>${personCell(u.name, u.email, !u.is_active)}${u.id === state.user.id ? '<span class="muted">This is you</span>' : ''}</td>
        <td>${isUser ? 'User' : 'Administrator'}</td>
        <td class="wrap">${isUser ? from.join('<br/>') || '<span class="status-badge status-queued">No account yet</span>' : '—'}</td>
        <td>${isUser ? (u.can_send_bulk ? 'Many people' : 'One person at a time') : '—'}</td>
        <td>${u.last_login_at ? fmtDate(u.last_login_at) : 'Never'}</td>
        <td><button type="button" class="btn btn-secondary btn-xs" onclick="openUserWindow(${u.id})">Edit</button></td>
      </tr>`;
    })
    .join('');
}

window.openUserWindow = (id = null) => {
  const user = admin.users.find((u) => u.id === id) || null;
  const isMe = user?.id === state.user.id;
  admin.editing = user;
  byId('user-form').reset();
  byId('user-window-title').textContent = user ? user.name || user.email : 'Add a user';
  byId('usr-name').value = user?.name || '';
  byId('usr-email').value = user?.email || '';
  byId('usr-password-field').classList.toggle('hidden', isMe); // your own password is on the Profile page
  byId('usr-password-label').textContent = user ? 'New password (empty keeps the old one)' : 'Temporary password';
  byId('usr-password').required = !user;
  byId('usr-role').value = user?.role || 'user';
  byId('usr-role').disabled = isMe;
  byId('usr-bulk').checked = Boolean(user?.can_send_bulk);
  byId('usr-active').checked = user ? user.is_active : true;
  byId('usr-active-row').classList.toggle('hidden', !user || isMe);
  byId('usr-delete').classList.toggle('hidden', !user || isMe);
  byId('usr-save').textContent = user ? 'Save changes' : 'Add user';
  byId('usr-accounts').innerHTML = admin.accounts.length
    ? admin.accounts
        .map((a) => `
      <label class="picker-item">
        <input type="checkbox" value="${a.id}" ${user?.account_ids.includes(a.id) ? 'checked' : ''} />
        <span>${escapeHtml(accountName(a))}</span>
        ${a.provider_type === 'demo' ? '<span class="muted" style="margin-left:auto">Practice, no real emails</span>' : ''}
      </label>`)
        .join('')
    : '<p class="muted">No email accounts yet. Connect one in Settings.</p>';
  showUserError('');
  togglePermissions();
  byId('user-window').classList.remove('hidden');
  byId('usr-name').focus();
};

const togglePermissions = () => byId('usr-permissions').classList.toggle('hidden', byId('usr-role').value !== 'user');
const closeUserWindow = () => byId('user-window').classList.add('hidden');
function showUserError(text) {
  byId('usr-error').textContent = text;
  byId('usr-error').classList.toggle('hidden', !text);
}

async function saveUser() {
  showUserError('');
  const user = admin.editing;
  const password = byId('usr-password').value;
  const body = {
    password,
    name: byId('usr-name').value,
    email: byId('usr-email').value,
    role: byId('usr-role').value,
    is_active: byId('usr-active').checked,
    can_send_bulk: byId('usr-bulk').checked,
    account_ids: [...byId('usr-accounts').querySelectorAll('input:checked')].map((box) => Number(box.value))
  };
  try {
    await api(user ? `/api/users/${user.id}` : '/api/users', { method: user ? 'PUT' : 'POST', body: JSON.stringify(body) });
  } catch (err) {
    return showUserError(err.message);
  }
  closeUserWindow();
  toast(user && !password ? 'Changes saved.' : 'Saved. Share the password with them privately.', 'success');
  loadUsers();
}

async function deleteUser() {
  const user = admin.editing;
  const ok = await confirmDialog({
    title: `Delete ${user.name || user.email}?`,
    body: '<p>Their templates, contacts, sent emails and replies are deleted too, and they disappear from the reports. This can’t be undone.</p><p>To keep the reports, untick “Can sign in” instead.</p>',
    confirmText: 'Delete user',
    danger: true
  });
  if (!ok) return;
  try {
    await api(`/api/users/${user.id}`, { method: 'DELETE' });
  } catch (err) {
    return showUserError(err.message);
  }
  closeUserWindow();
  toast('User deleted.', 'info');
  loadUsers();
}

// ---------------- Reports ----------------
// First and last moment of the chosen period, in the administrator's own time zone.
function reportPeriod() {
  const now = new Date();
  const midnight = (daysFromToday) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysFromToday);
  const period = byId('rep-period').value;
  if (period === 'month') return [new Date(now.getFullYear(), now.getMonth(), 1), null];
  if (period === 'custom') {
    const pick = (id, extraDays) => {
      const [y, m, d] = byId(id).value.split('-').map(Number);
      return y ? new Date(y, m - 1, d + extraDays) : null;
    };
    return [pick('rep-from', 0), pick('rep-to', 1)];
  }
  return [period === 'all' ? null : midnight(1 - Number(period)), null];
}

function reportQuery(extra = {}) {
  const [from, to] = reportPeriod();
  const query = new URLSearchParams();
  if (from) query.set('from', from.toISOString());
  if (to) query.set('to', to.toISOString());
  if (byId('rep-practice').checked) query.set('practice', '1');
  for (const [key, value] of Object.entries(extra)) if (value) query.set(key, value);
  return query;
}

const toggleCustomDates = () =>
  document.querySelectorAll('.rep-custom').forEach((el) => el.classList.toggle('hidden', byId('rep-period').value !== 'custom'));

function loadReports() {
  admin.page = 1;
  return refreshReports();
}

const initial = (name) => escapeHtml((Array.from(name.trim())[0] || '?').toUpperCase());
const nameOf = (u) => u.name || u.email;
const longDate = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const personText = (name, email) => (name && name !== email ? `${name} (${email})` : email);
const extraLines = (e) =>
  [e.cc && `Cc ${e.cc}`, e.bcc && `Bcc ${e.bcc}`, e.files.length && `Attached: ${e.files.join(', ')}`]
    .filter(Boolean)
    .map((line) => `<p class="muted">${escapeHtml(line)}</p>`)
    .join('');

// Who the chosen user is and how it is going. "u" is one user in full, or the totals of everyone.
function reportHeader(u, everyone) {
  const n = everyone ? u : u.numbers;
  const figures = [
    [n.sent, 'Emails sent'],
    [n.opened, 'Opened', n.sent],
    [n.replied, 'Got a reply', n.sent],
    [n.failed, 'Not delivered']
  ];
  const facts = everyone ? [] : [
    ['Sends from', escapeHtml(u.accounts.join(', ')) || 'No email account yet'],
    ['Last signed in', u.last_login_at ? fmtDate(u.last_login_at) : 'Never'],
    ['User since', longDate(u.created_at)],
    ['May email many at once', u.can_send_bulk ? 'Yes' : 'No'],
    ['Saved', `${plural(u.templates, 'template', 'templates')}, ${plural(u.contacts, 'contact', 'contacts')}`]
  ];
  return `
    <div class="card rep-head">
      <div class="rep-who">
        <span class="user-avatar" aria-hidden="true">${everyone ? '✱' : initial(nameOf(u))}</span>
        <div>
          <h2>${everyone ? 'Everyone' : escapeHtml(nameOf(u))}</h2>
          <p class="muted">${everyone ? plural(u.users, 'user', 'users') : escapeHtml(u.email)}${!everyone && !u.is_active ? ' <span class="status-badge status-failed">Turned off</span>' : ''}</p>
        </div>
      </div>
      <dl class="rep-figures">${figures
        .map(([value, label, whole]) => `<div><dt>${label}</dt><dd>${value}${whole ? ` <span>${percent(value, whole)}%</span>` : ''}</dd></div>`)
        .join('')}</dl>
      ${facts.length ? `<dl class="rep-facts">${facts.map(([name, html]) => `<div><dt>${name}</dt><dd>${html}</dd></div>`).join('')}</dl>` : ''}
      <p class="muted practice-note"></p>
    </div>`;
}

function replyPreview(r) {
  const who = escapeHtml(r.from_name || r.from_email);
  return `<div class="conv-reply ${r.is_bounce ? 'bounce' : ''}">
    <div class="conv-line"><strong>${r.is_bounce ? 'Returned by the mail server' : `${who} replied`}</strong><time>${fmtDate(r.received_at)}</time></div>
    <p>${escapeHtml(r.preview) || '<span class="muted">(No text)</span>'}</p>
  </div>`;
}

// An email that was sent, with what came back underneath it. Inside a campaign everyone got
// the same message, so there each one is listed by person and without the message.
function conversation(e, { showSender = false, inCampaign = false } = {}) {
  const to = escapeHtml(personText(e.to_name, e.to_email));
  const older = e.reply_count - e.replies.filter((r) => !r.is_bounce).length;
  const time = new Date(e.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `
    <article class="conv ${inCampaign ? 'conv-small' : ''}" data-email="${e.id}">
      ${inCampaign ? '' : `<div class="conv-line">
        <span>${showSender ? `${userButton(e.user_id, e.user_name || e.user_email)} to ` : 'To '}<strong>${to}</strong></span>
        <time>${time}</time>
      </div>`}
      <div class="conv-title">
        <h5><button type="button" class="conv-toggle" aria-expanded="false" aria-controls="conv-full-${e.id}">${inCampaign ? to : escapeHtml(e.subject || '(No subject)')}</button></h5>
        <span class="conv-result">${inCampaign ? `<time>${fmtDate(e.at)}</time> ` : ''}${emailResult(e)}</span>
      </div>
      <div class="conv-preview">
        ${inCampaign ? '' : `<p>${escapeHtml(e.preview) || '<span class="muted">(No text)</span>'}</p>${extraLines(e)}`}
        ${e.error_message ? `<p class="conv-problem">${escapeHtml(e.error_message)}</p>` : ''}
        ${older > 0 ? `<p class="muted">${plural(older, 'earlier reply', 'earlier replies')}. Open the email to read everything.</p>` : ''}
        ${e.replies.map(replyPreview).join('')}
      </div>
      <div class="conv-full hidden" id="conv-full-${e.id}"></div>
    </article>`;
}

// A list under one postmark per day.
function listByDay(items, dateOf, render) {
  const days = new Map();
  for (const item of items) {
    const key = new Date(dateOf(item)).toDateString();
    days.set(key, [...(days.get(key) || []), item]);
  }
  return [...days.values()]
    .map((list) => {
      const date = new Date(dateOf(list[0]));
      const part = (options) => date.toLocaleDateString(undefined, options);
      const full = part({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      return `
        <section class="rep-day">
          <h4 class="postmark" aria-label="${full}" title="${full}"><span>${part({ weekday: 'short' })}</span><b>${date.getDate()}</b><span>${part({ month: 'short' })}${
            date.getFullYear() === new Date().getFullYear() ? '' : ` ${date.getFullYear()}`
          }</span></h4>
          <div class="rep-day-list">${list.map(render).join('')}</div>
        </section>`;
    })
    .join('');
}

function campaignCard(c, showSender) {
  const total = c.sent + c.failed;
  // Each email is in one part only, so the bar adds up to everyone in the campaign.
  const parts = [
    ['reply', c.replied, 'replied'],
    ['open', c.opened - c.replied, 'opened, no reply'],
    ['rest', c.sent - c.opened, 'not opened yet'],
    ['fail', c.failed, 'not delivered']
  ].filter(([, n]) => n > 0);
  return `
    <article class="camp" data-campaign="${c.id}">
      <div class="conv-title">
        <h5>${escapeHtml(c.name)}</h5>
        <span class="conv-result">${c.practice ? '<span class="muted">Practice</span> ' : ''}<time>${fmtDate(c.at)}</time></span>
      </div>
      <p class="muted">${showSender ? `By ${userButton(c.user_id, c.user_name || c.user_email)}, sent` : 'Sent'} to ${plural(total, 'person', 'people')}${c.from_email ? ` from ${escapeHtml(c.from_email)}` : ''}${c.status === 'running' ? '. Still sending' : c.status === 'paused' ? '. Paused' : ''}</p>
      <div class="camp-bar" aria-hidden="true">${parts.map(([tone, n]) => `<i class="part-${tone}" style="flex-grow:${n}"></i>`).join('')}</div>
      <ul class="camp-legend">${parts.map(([tone, n, label]) => `<li><i class="part-${tone}" aria-hidden="true"></i><b>${n}</b> ${label}</li>`).join('')}</ul>
      <div class="camp-message">
        <strong>${escapeHtml(c.subject || '(No subject)')}</strong>
        <p>${escapeHtml(c.preview) || '<span class="muted">(No text)</span>'}</p>
        ${extraLines(c)}
      </div>
      <button type="button" class="btn btn-secondary btn-sm camp-toggle" aria-expanded="false" aria-controls="camp-people-${c.id}">Show people and replies</button>
      <div class="camp-people rep-scroll hidden" id="camp-people-${c.id}" tabindex="0" role="region" aria-label="People in ${escapeHtml(c.name)}"></div>
    </article>`;
}

function replyCard(r, showSender) {
  return `
    <article class="conv">
      <div class="conv-line">
        <span><strong>${escapeHtml(personText(r.from_name, r.from_email))}</strong>${showSender ? ` to ${userButton(r.user_id, r.user_name || r.user_email)}` : ''}</span>
        <time>${new Date(r.received_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time>
      </div>
      <blockquote class="reply-text">${escapeHtml(r.message) || '<span class="muted">(No text)</span>'}</blockquote>
      <p class="reply-to">Answer to <button type="button" class="btn-link" onclick="openEmailReport(${r.email_id})">${escapeHtml(r.sent_subject || '(No subject)')}</button><span class="muted">, ${
        r.campaign_name ? `campaign ${escapeHtml(r.campaign_name)}` : 'a single email'
      }, sent ${fmtDate(r.sent_at)}${r.practice ? ' (practice)' : ''}</span></p>
    </article>`;
}

function userRow(u) {
  return `<li><button type="button" class="rep-user-row" onclick="showUserActivity(${u.id})">
    <span class="user-avatar" aria-hidden="true">${initial(nameOf(u))}</span>
    <span class="rep-user-name"><strong>${escapeHtml(nameOf(u))}</strong><span class="muted">${escapeHtml(u.email)}${u.is_active ? '' : ' (turned off)'}</span></span>
    ${[[u.campaigns, 'campaign', 'campaigns'], [u.singles, 'single email', 'single emails'], [u.replies, 'reply', 'replies'], [u.failed, 'not delivered', 'not delivered']]
      .map(([n, one, many]) => `<span class="rep-user-number"><b>${n}</b> ${n === 1 ? one : many}</span>`)
      .join('')}
  </button></li>`;
}

function peopleList(u) {
  const { people, totalPeople } = u;
  return `<ul class="panel-list">${people
    .map((p) => `<li><div><strong>${escapeHtml(p.name || p.email)}</strong>${p.name ? `<span class="muted">${escapeHtml(p.email)}</span>` : ''}</div>
      <span class="muted">${p.sent} sent${p.failed ? `, ${p.failed} not delivered` : ''}, ${plural(p.opens, 'open', 'opens')}, ${plural(p.replies, 'reply', 'replies')}</span></li>`)
    .join('')}</ul>${totalPeople > people.length ? `<p class="muted">The first ${people.length} of ${totalPeople}, most replies first.</p>` : ''}`;
}

// The people in a campaign, those who replied first. More are added a page at a time.
async function showCampaignPeople(card, page = 1) {
  const list = card.querySelector('.camp-people');
  const data = await api(`/api/reports/emails?${reportQuery({ campaign_id: card.dataset.campaign, page })}`);
  list.querySelector('.camp-more')?.remove();
  list.insertAdjacentHTML('beforeend', data.emails.map((e) => conversation(e, { inCampaign: true })).join(''));
  const left = data.total - page * data.pageSize;
  if (left > 0) list.insertAdjacentHTML('beforeend', `<button type="button" class="btn btn-secondary btn-sm camp-more" data-page="${page + 1}">Show more people (${left} left)</button>`);
}

async function toggleCampaign(button) {
  const list = button.nextElementSibling;
  if (!list.innerHTML) {
    try {
      await withBusy(button, 'Loading…', () => showCampaignPeople(button.closest('.camp')));
    } catch (err) {
      return toast(err.message, 'error');
    }
  }
  const open = list.classList.contains('hidden');
  list.classList.toggle('hidden', !open);
  button.setAttribute('aria-expanded', open);
  button.textContent = open ? 'Hide people and replies' : 'Show people and replies';
}

// Opens or closes the whole email in place. It is loaded the first time.
async function toggleConversation(button) {
  const item = button.closest('.conv');
  const full = item.querySelector('.conv-full');
  if (!full.innerHTML) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const html = emailInFull(await api(`/api/reports/emails/${item.dataset.email}`));
      full.classList.remove('hidden');
      full.innerHTML = html;
    } catch (err) {
      return toast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
    button.focus({ preventScroll: true });
  }
  const open = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', open);
  full.classList.toggle('hidden', !open);
  item.querySelector('.conv-preview').classList.toggle('hidden', open);
}

// What each tab asks for, what it draws and what it says when there is nothing.
const REPORT_TABS = {
  users: { label: 'Users', count: (n) => n.users, hint: 'Choose one to open it' },
  campaigns: {
    label: 'Campaigns', count: (n) => n.campaigns, hint: 'One email to many people',
    url: 'campaigns', items: 'campaigns', search: 'Search campaign, person or subject', nothing: 'No campaigns sent yet.',
    draw: (list, all) => list.map((c) => campaignCard(c, all)).join('')
  },
  singles: {
    label: 'Single emails', count: (n) => n.singles, hint: 'Written to one person',
    url: 'emails', kind: 'single', items: 'emails', search: 'Search person or subject', nothing: 'No single emails sent yet.',
    draw: (list, all) => listByDay(list, (e) => e.at, (e) => conversation(e, { showSender: all }))
  },
  replies: {
    label: 'Replies', count: (n) => n.replies, hint: 'What people answered',
    url: 'replies', items: 'replies', search: 'Search person or words', nothing: 'No replies yet.',
    draw: (list, all) => listByDay(list, (r) => r.received_at, (r) => replyCard(r, all))
  },
  people: { label: 'People', count: (n) => n.people, hint: 'Everyone they wrote to' }
};

async function refreshReports() {
  const seq = ++admin.reportSeq;
  try {
    await drawReports(() => seq !== admin.reportSeq); // a newer choice replaces this one
  } catch (err) {
    if (seq !== admin.reportSeq) return;
    byId('rep-content').classList.add('hidden');
    byId('rep-error').classList.remove('hidden');
    byId('rep-error').textContent = `The report could not be loaded: ${err.message} If MailPulse was just updated, stop it and start it again, then refresh this page.`;
  }
}

async function drawReports(outdated) {
  const search = byId('rep-search').value.trim();
  const theirs = (extra) => reportQuery({ user_id: admin.person, ...extra });
  const [byUser, about] = await Promise.all([
    api(`/api/reports/users?${reportQuery()}`),
    admin.person ? api(`/api/reports/users/${admin.person}?${reportQuery()}`).catch(() => null) : null
  ]);
  if (outdated()) return;
  const { users } = byUser;
  if (users.some((u) => u.campaigns === undefined)) throw new Error('The server is older than this page.');
  if (admin.person && !about) admin.person = ''; // no longer here
  const total = (key) => users.reduce((sum, u) => sum + u[key], 0);
  const everyone = { users: users.length };
  for (const key of ['sent', 'opened', 'replied', 'replies', 'failed', 'campaigns', 'singles']) everyone[key] = total(key);
  const numbers = about ? { ...about.numbers, people: about.totalPeople } : everyone;

  const tabs = about ? ['campaigns', 'singles', 'replies', 'people'] : ['users', 'campaigns', 'singles', 'replies'];
  // A new choice of user starts where there is something to see.
  if (!tabs.includes(admin.tab)) admin.tab = about ? tabs.find((key) => REPORT_TABS[key].count(numbers)) || 'campaigns' : 'users';
  const tab = REPORT_TABS[admin.tab];
  const result = admin.tab === 'singles' ? admin.result : '';
  const data = tab.url ? await api(`/api/reports/${tab.url}?${theirs({ kind: tab.kind, search, result, page: admin.page })}`) : null;
  if (outdated()) return;

  byId('rep-error').classList.add('hidden');
  byId('rep-content').classList.remove('hidden');
  byId('rep-users-export').dataset.url = `/api/reports/users/export?${theirs()}`;
  byId('rep-emails-export').dataset.url = `/api/reports/emails/export?${theirs()}`;

  const select = byId('rep-user');
  select.innerHTML = '<option value="">Everyone</option>' + (about && !users.some((u) => u.id === about.id) ? [about, ...users] : users)
    .map((u) => `<option value="${u.id}">${escapeHtml(nameOf(u))}${u.is_active ? '' : ' (turned off)'}</option>`)
    .join('');
  select.value = admin.person;
  byId('rep-back').classList.toggle('hidden', !about);
  byId('rep-back').textContent = admin.back?.view ? '← Back to Dashboard' : '← Back to everyone';

  byId('rep-person').innerHTML = reportHeader(about || everyone, !about);
  showPracticeNote(byId('view-reports'), about ? 0 : byUser.practiceHidden); // the count covers all users

  // The buttons are drawn again, so keyboard users stay on the one they pressed.
  const { tab: focusTab, result: focusResult } = document.activeElement?.dataset || {};
  byId('rep-tabs').innerHTML = tabs
    .map((key) => `<button type="button" data-tab="${key}" aria-pressed="${key === admin.tab}"><b>${REPORT_TABS[key].count(numbers)}</b><span><strong>${REPORT_TABS[key].label}</strong><span class="muted">${REPORT_TABS[key].hint}</span></span></button>`)
    .join('');
  byId('rep-tools').classList.toggle('hidden', !data);
  if (tab.search) byId('rep-search').placeholder = tab.search;
  byId('rep-results').innerHTML = admin.tab !== 'singles' ? '' : [['', 'All', 'all'], ['replied', 'Replied', 'replied'], ['waiting', 'No reply yet', 'waiting'], ['failed', 'Not delivered', 'failed']]
    .map(([value, label, key]) => `<button type="button" data-result="${value}" aria-pressed="${result === value}">${label} <span>${data.counts[key]}</span></button>`)
    .join('');
  if (focusTab !== undefined) byId('rep-tabs').querySelector(`[data-tab="${focusTab}"]`)?.focus({ preventScroll: true });
  if (focusResult !== undefined) byId('rep-results').querySelector(`[data-result="${focusResult}"]`)?.focus({ preventScroll: true });

  const note = (text) => `<div class="empty-note">${text}</div>`;
  const narrowed = search || result || byId('rep-period').value !== 'all';
  byId('rep-list').innerHTML =
    admin.tab === 'users' ? (users.length ? `<ul class="rep-users">${users.map(userRow).join('')}</ul>` : note('No users yet.'))
    : admin.tab === 'people' ? (about.people.length ? peopleList(about) : note('They haven’t written to anyone yet.'))
    : data[tab.items].length ? tab.draw(data[tab.items], !about)
    : note(narrowed ? 'Nothing matches. Try another period or search.' : tab.nothing);
  byId('rep-list').scrollTop = 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  byId('rep-pager').classList.toggle('hidden', pages === 1);
  byId('rep-page').textContent = `Page ${admin.page} of ${pages}`;
  byId('rep-prev').disabled = admin.page <= 1;
  byId('rep-next').disabled = admin.page >= pages;
}

function bindAdminEvents() {
  byId('btn-new-user').addEventListener('click', () => openUserWindow());
  byId('usr-role').addEventListener('change', togglePermissions);
  byId('usr-cancel').addEventListener('click', closeUserWindow);
  byId('usr-delete').addEventListener('click', deleteUser);
  byId('user-form').addEventListener('submit', (e) => {
    e.preventDefault();
    withBusy(byId('usr-save'), 'Saving…', saveUser);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') byId('thread-drawer-backdrop').classList.add('hidden');
    const isOpen = (id) => !byId(id).classList.contains('hidden');
    if (e.key === 'Escape' && isOpen('user-window') && !isOpen('modal-backdrop')) closeUserWindow();
  });

  const fromStart = () => {
    admin.page = 1;
    refreshReports();
  };
  byId('report-filters').addEventListener('submit', (e) => e.preventDefault());
  byId('report-filters').addEventListener('change', (e) => {
    if (e.target.id === 'rep-user') {
      rememberPlace();
      admin.person = e.target.value;
      admin.tab = '';
      admin.result = '';
      byId('rep-search').value = '';
    }
    toggleCustomDates();
    fromStart();
  });
  byId('rep-back').addEventListener('click', leaveUser);
  byId('rep-tabs').addEventListener('click', (e) => {
    const button = e.target.closest('[data-tab]');
    if (!button) return;
    admin.tab = button.dataset.tab;
    admin.result = '';
    byId('rep-search').value = '';
    fromStart();
  });
  byId('rep-results').addEventListener('click', (e) => {
    const button = e.target.closest('[data-result]');
    if (!button) return;
    admin.result = button.dataset.result;
    fromStart();
  });
  byId('rep-list').addEventListener('click', async (e) => {
    const button = e.target.closest('button');
    if (button?.matches('.conv-toggle')) toggleConversation(button);
    if (button?.matches('.camp-toggle')) toggleCampaign(button);
    if (button?.matches('.camp-more')) {
      await withBusy(button, 'Loading…', () => showCampaignPeople(button.closest('.camp'), Number(button.dataset.page))).catch((err) => toast(err.message, 'error'));
    }
  });
  let typing;
  byId('rep-search').addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(fromStart, 250);
  });
  for (const [id, step] of [['rep-prev', -1], ['rep-next', 1]]) {
    byId(id).addEventListener('click', () => {
      admin.page += step;
      refreshReports().then(() => byId('rep-tabs').scrollIntoView({ block: 'start' }));
    });
  }
}

// ---------------- Profile (both roles) ----------------
async function loadProfile() {
  let data;
  try {
    data = await api('/api/profile');
  } catch (err) {
    return toast(err.message, 'error');
  }
  byId('profile-name').value = data.user.name;
  byId('profile-email').value = data.user.email;
  byId('profile-access').classList.toggle('hidden', data.user.role !== 'user');
  byId('profile-bulk').textContent = data.user.can_send_bulk
    ? 'You can email many people at once.'
    : 'You can email one person at a time.';
  byId('profile-accounts').innerHTML = data.accounts.length
    ? data.accounts
        .map((a) => `
      <div class="account-card">
        <div>
          <strong>${escapeHtml(a.email || a.label)}</strong>
          <div class="muted">${escapeHtml([a.label, a.sender_name && `shown as “${a.sender_name}”`].filter(Boolean).join(' · '))}</div>
        </div>
        ${a.provider_type === 'demo' ? '<span class="status-badge status-queued">Practice, no real emails</span>' : ''}
      </div>`)
        .join('')
    : '<div class="empty-note">You can’t send from any email account yet. Ask your administrator to give you one.</div>';
}

function bindProfileEvents() {
  byId('btn-open-profile').addEventListener('click', () => setView('profile'));
  byId('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = byId('profile-name').value.trim();
    try {
      await api('/api/profile', { method: 'PUT', body: JSON.stringify({ name }) });
      state.user.name = name;
      byId('user-name').textContent = name;
      toast('Name saved.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}
