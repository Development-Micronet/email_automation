// The CSV files people can download, and the columns they can choose for each one.
const { toCsv } = require('./reports');

const yesNo = (value) => (value ? 'Yes' : 'No');
const RESULT_NAMES = { queued: 'Waiting', sending: 'Sending', failed: 'Not delivered', cancelled: 'Cancelled' };
const resultOf = (r) => RESULT_NAMES[r.status] || (r.reply_count > 0 ? 'Replied' : r.open_count > 0 ? 'Opened' : 'Sent');

// Each column is [key, title in the file, how to get the value].
const EXPORTS = {
  users: [
    ['user', 'User', (u) => u.name],
    ['user_email', 'User email', (u) => u.email],
    ['can_sign_in', 'Can sign in', (u) => yesNo(u.is_active)],
    ['accounts', 'Email accounts', (u) => u.accounts],
    ['campaigns', 'Campaigns', (u) => u.campaigns],
    ['singles', 'Single emails', (u) => u.singles],
    ['sent', 'Emails sent', (u) => u.sent],
    ['people', 'Different people', (u) => u.people],
    ['failed', 'Not delivered', (u) => u.failed],
    ['opened', 'Opened', (u) => u.opened],
    ['open_rate', 'Open rate %', (u) => u.open_rate],
    ['replied', 'Emails with a reply', (u) => u.replied],
    ['replies', 'Replies received', (u) => u.replies],
    ['reply_rate', 'Reply rate %', (u) => u.reply_rate],
    ['last_sent', 'Last sent (UTC)', (u) => u.last_sent_at]
  ],
  emails: [
    ['user', 'User', (e) => e.user_name],
    ['user_email', 'User email', (e) => e.user_email],
    ['from', 'Sent from', (e) => e.from_email],
    ['to', 'Sent to', (e) => e.to_email],
    ['name', 'Name', (e) => e.to_name],
    ['cc', 'Cc', (e) => e.cc],
    ['bcc', 'Bcc', (e) => e.bcc],
    ['subject', 'Subject', (e) => e.subject],
    ['result', 'Result', resultOf],
    ['date', 'Date (UTC)', (e) => e.at],
    ['opens', 'Times opened', (e) => e.open_count],
    ['replies', 'Replies', (e) => e.reply_count],
    ['first_reply', 'First reply (UTC)', (e) => e.replied_at],
    ['latest_reply', 'Latest reply', (e) => e.last_reply_snippet]
  ],
  campaign: [
    ['email', 'Email', (r) => r.email],
    ['name', 'Name', (r) => r.name],
    ['result', 'Result', resultOf],
    ['subject', 'Subject', (r) => r.rendered_subject],
    ['date', 'Sent (UTC)', (r) => r.sent_at],
    ['opens', 'Times opened', (r) => r.open_count],
    ['replies', 'Replies', (r) => r.reply_count],
    ['first_reply', 'First reply (UTC)', (r) => r.replied_at],
    ['latest_reply', 'Latest reply', (r) => r.last_reply_snippet]
  ]
};

const columnChoices = () =>
  Object.fromEntries(Object.entries(EXPORTS).map(([name, columns]) => [name, columns.map(([key, title]) => ({ key, title }))]));

// The columns named in ?columns=a,b in the usual order. Without it, all of them.
function chosenColumns(name, query) {
  const all = EXPORTS[name];
  if (query.columns === undefined) return all;
  const wanted = String(query.columns).split(',').filter(Boolean);
  if (!wanted.length || wanted.some((key) => !all.some(([known]) => known === key))) {
    throw Object.assign(new Error('Choose at least one column from the list.'), { status: 400 });
  }
  return all.filter(([key]) => wanted.includes(key));
}

// "load" gets the rows, and only runs once the choice of columns is known to be fine.
async function sendExport(req, res, name, fileName, load) {
  const columns = chosenColumns(name, req.query);
  const rows = await load();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}.csv"`);
  res.send(toCsv(columns.map(([, title]) => title), rows.map((row) => columns.map(([, , value]) => value(row)))));
}

module.exports = { columnChoices, sendExport };
