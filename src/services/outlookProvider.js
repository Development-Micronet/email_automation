const fs = require('node:fs');
const path = require('node:path');
const { getDb, getAllSettings, updateSettings, mergeAccountConfig } = require('../db');

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const SCOPES = 'offline_access User.Read Mail.Send Mail.Read';

function getOAuthConfig(settings) {
  const clientId = (settings.microsoft_client_id || '').trim();
  const clientSecret = (settings.microsoft_client_secret || '').trim();
  const tenantId = (settings.microsoft_tenant_id || 'common').trim() || 'common';
  const redirectUri = (
    settings.microsoft_redirect_uri || 'http://localhost:3000/api/auth/microsoft/callback'
  ).trim();

  if (!clientId || !clientSecret) {
    throw new Error('Microsoft Client ID and Client Secret are required in Global Settings or .env.');
  }

  return { clientId, clientSecret, tenantId, redirectUri };
}

function getMicrosoftAuthUrl(settings, stateParam = '') {
  const { clientId, tenantId, redirectUri } = getOAuthConfig(settings);
  const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_mode', 'query');
  url.searchParams.set('scope', SCOPES);
  url.searchParams.set('prompt', 'select_account');
  if (stateParam) url.searchParams.set('state', stateParam);
  return url.toString();
}

async function persistMicrosoftTokens(serialized, email, settings, accountId) {
  const db = getDb();
  if (accountId) {
    await mergeAccountConfig(accountId, { microsoft_tokens: serialized }, { email });
    return;
  }

  await updateSettings({ microsoft_tokens: serialized }, db);
  if (email) {
    const account = {
      email,
      label: `Outlook (${email})`,
      config_json: JSON.stringify({ microsoft_tokens: serialized })
    };
    const existing = await db.senderAccount.findFirst({
      where: { provider_type: 'outlook_oauth2' },
      orderBy: { id: 'asc' }
    });
    if (existing) {
      await db.senderAccount.update({ where: { id: existing.id }, data: account });
    } else {
      await db.senderAccount.create({
        data: {
          ...account,
          provider_type: 'outlook_oauth2',
          sender_name: settings.sender_name || '',
          created_at: new Date().toISOString()
        }
      });
    }
  }
}

async function exchangeMicrosoftCode(code, settings, accountId = null) {
  settings ??= await getAllSettings();
  const { clientId, clientSecret, tenantId, redirectUri } = getOAuthConfig(settings);
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    scope: SCOPES,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code'
  });

  const tokRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  const tokData = await tokRes.json();
  if (!tokRes.ok || tokData.error) {
    throw new Error(tokData.error_description || tokData.error || 'Failed to exchange Microsoft OAuth code.');
  }

  const meRes = await fetch(`${GRAPH_BASE}/me`, {
    headers: { Authorization: `Bearer ${tokData.access_token}` }
  });
  const meData = await meRes.json();
  if (!meRes.ok) {
    throw new Error(meData.error?.message || 'Failed to read Microsoft user profile.');
  }

  const email = (meData.mail || meData.userPrincipalName || '').trim().toLowerCase();
  const stored = {
    access_token: tokData.access_token,
    refresh_token: tokData.refresh_token || '',
    expires_at: Date.now() + Number(tokData.expires_in || 3600) * 1000,
    email
  };

  await persistMicrosoftTokens(JSON.stringify(stored), email, settings, accountId);
  return { email, tokens: stored };
}

async function getValidMicrosoftToken(settings) {
  if (!settings.microsoft_tokens) {
    throw new Error('Microsoft Outlook OAuth2 is not connected yet. Click "Connect Microsoft" first.');
  }

  let tokens;
  try {
    tokens = JSON.parse(settings.microsoft_tokens);
  } catch {
    throw new Error('Invalid Microsoft OAuth tokens stored. Please reconnect.');
  }

  if (tokens.access_token && tokens.expires_at && Date.now() < Number(tokens.expires_at) - 60000) {
    return { accessToken: tokens.access_token, email: tokens.email || settings.gmail_user || '' };
  }

  if (!tokens.refresh_token) {
    throw new Error('Microsoft access token expired and no refresh token is available. Please reconnect.');
  }

  const { clientId, clientSecret, tenantId } = getOAuthConfig(settings);
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    scope: SCOPES,
    refresh_token: tokens.refresh_token,
    grant_type: 'refresh_token'
  });

  const tokRes = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
  const tokData = await tokRes.json();
  if (!tokRes.ok || tokData.error) {
    throw new Error(tokData.error_description || tokData.error || 'Failed to refresh Microsoft token.');
  }

  const updated = {
    access_token: tokData.access_token,
    refresh_token: tokData.refresh_token || tokens.refresh_token,
    expires_at: Date.now() + Number(tokData.expires_in || 3600) * 1000,
    email: tokens.email || settings.gmail_user || ''
  };

  await persistMicrosoftTokens(JSON.stringify(updated), updated.email, settings, settings.account_id || null);
  return { accessToken: updated.access_token, email: updated.email };
}

async function verifyMicrosoftConnection(settings) {
  if (!settings.microsoft_tokens) {
    return {
      ok: false,
      mode: 'outlook_oauth2',
      message: 'Microsoft Outlook is not authorized yet. Click "Connect Microsoft" first.'
    };
  }
  const { accessToken } = await getValidMicrosoftToken(settings);
  const meRes = await fetch(`${GRAPH_BASE}/me`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const me = await meRes.json();
  if (!meRes.ok) {
    throw new Error(me.error?.message || 'Microsoft Graph connection failed.');
  }
  const email = me.mail || me.userPrincipalName || settings.gmail_user;
  return {
    ok: true,
    mode: 'outlook_oauth2',
    email,
    message: `Connected via Microsoft Graph API as ${email}`
  };
}

function parseEmailList(raw = '') {
  return String(raw || '')
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter((s) => s.includes('@'))
    .map((address) => ({ emailAddress: { address } }));
}

async function sendEmailViaMicrosoftGraph(
  { to, cc = '', bcc = '', replyTo = '', subject, html, text, attachments = [] },
  settings
) {
  const { accessToken } = await getValidMicrosoftToken(settings);

  const graphAttachments = [];
  for (const att of attachments || []) {
    if (!att || !att.path || !fs.existsSync(att.path)) continue;
    graphAttachments.push({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: att.originalName || att.filename || path.basename(att.path),
      contentType: att.mimeType || 'application/octet-stream',
      contentBytes: fs.readFileSync(att.path).toString('base64')
    });
  }

  const ccRecipients = parseEmailList(cc);
  const bccRecipients = parseEmailList(bcc);
  const replyToList = parseEmailList(replyTo);

  // Create draft first to capture conversationId and internetMessageId for exact reply tracking
  const createRes = await fetch(`${GRAPH_BASE}/me/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      subject,
      body: {
        contentType: html ? 'HTML' : 'Text',
        content: html || text || ''
      },
      toRecipients: [{ emailAddress: { address: to } }],
      ...(ccRecipients.length ? { ccRecipients } : {}),
      ...(bccRecipients.length ? { bccRecipients } : {}),
      ...(replyToList.length ? { replyTo: replyToList } : {}),
      ...(graphAttachments.length ? { attachments: graphAttachments } : {})
    })
  });

  const draft = await createRes.json();
  if (!createRes.ok) {
    throw new Error(draft.error?.message || `Microsoft Graph failed to create message (${createRes.status})`);
  }

  const sendRes = await fetch(`${GRAPH_BASE}/me/messages/${encodeURIComponent(draft.id)}/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!sendRes.ok) {
    const errBody = await sendRes.json().catch(() => ({}));
    throw new Error(errBody.error?.message || `Microsoft Graph send failed (${sendRes.status})`);
  }

  return {
    ok: true,
    mode: 'outlook_oauth2',
    messageId: draft.id || '',
    rfcMessageId: draft.internetMessageId || '',
    threadId: draft.conversationId || ''
  };
}

function getInternetHeader(headers = [], name) {
  const target = name.toLowerCase();
  const found = headers.find((h) => String(h.name || '').toLowerCase() === target);
  return found ? found.value : '';
}

async function fetchRepliesViaMicrosoftGraph(settings, conversationIds = []) {
  const { accessToken, email: myEmail } = await getValidMicrosoftToken(settings);
  const convSet = new Set(conversationIds.filter(Boolean));
  const url = new URL(`${GRAPH_BASE}/me/mailFolders/Inbox/messages`);
  url.searchParams.set('$top', '100');
  url.searchParams.set('$orderby', 'receivedDateTime desc');
  url.searchParams.set(
    '$select',
    'id,conversationId,internetMessageId,internetMessageHeaders,from,subject,bodyPreview,body,receivedDateTime'
  );

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || `Microsoft Graph reply sync failed (${res.status})`);
  }

  const myLower = String(myEmail || settings.gmail_user || '').toLowerCase();
  const replies = [];

  for (const msg of data.value || []) {
    const fromEmail = (msg.from?.emailAddress?.address || '').toLowerCase();
    if (!fromEmail || (myLower && fromEmail === myLower)) continue;

    // Prefer messages in tracked conversations or replies matching sent subjects/headers
    const convId = msg.conversationId || '';
    if (convSet.size > 0 && convId && !convSet.has(convId)) {
      // Allow fallback match if headers point to one of our sent emails
      const headers = msg.internetMessageHeaders || [];
      const inReplyTo = getInternetHeader(headers, 'In-Reply-To');
      if (!inReplyTo && !String(msg.subject || '').toLowerCase().startsWith('re:')) {
        continue;
      }
    }

    const headers = msg.internetMessageHeaders || [];
    const inReplyTo = getInternetHeader(headers, 'In-Reply-To');
    const refsRaw = getInternetHeader(headers, 'References');
    const references = refsRaw ? refsRaw.split(/\s+/).filter(Boolean) : [];
    const bodyContent = msg.body?.content || '';
    const isHtml = String(msg.body?.contentType || '').toLowerCase() === 'html';

    replies.push({
      messageId: msg.internetMessageId || msg.id,
      inReplyTo,
      references,
      threadId: convId,
      fromEmail,
      fromName: msg.from?.emailAddress?.name || '',
      subject: msg.subject || '',
      text: isHtml ? msg.bodyPreview || '' : bodyContent.trim(),
      html: isHtml ? bodyContent : '',
      snippet: String(msg.bodyPreview || '').replace(/\s+/g, ' ').trim().slice(0, 220),
      receivedAt: msg.receivedDateTime || new Date().toISOString()
    });
  }

  return replies;
}

module.exports = {
  getMicrosoftAuthUrl,
  exchangeMicrosoftCode,
  verifyMicrosoftConnection,
  sendEmailViaMicrosoftGraph,
  fetchRepliesViaMicrosoftGraph
};
