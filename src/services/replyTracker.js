const crypto = require('node:crypto');
const {
  getDb,
  transaction,
  getAllSettings,
  updateSettings,
  recalculateCampaignCounters,
  lockCampaign,
  getSenderAccountById,
  accountToProviderSettings
} = require('../db');
const { toId } = require('../prisma');
const gmailProvider = require('./gmailProvider');
const outlookProvider = require('./outlookProvider');

function normalizeMsgId(id) {
  return String(id || '').trim().toLowerCase();
}

function normalizeSubject(subj) {
  return String(subj || '')
    .replace(/^(re|fwd|fw):\s*/gi, '')
    .trim()
    .toLowerCase();
}

function matchReplyToRecipient(reply, recipients) {
  const inReplyTo = normalizeMsgId(reply.inReplyTo);
  const refSet = new Set((reply.references || []).map(normalizeMsgId).filter(Boolean));
  if (inReplyTo) refSet.add(inReplyTo);

  // 1. Exact threadId match (Gmail API)
  if (reply.threadId) {
    const byThread = recipients.find((r) => r.thread_id && r.thread_id === reply.threadId);
    if (byThread) return byThread;
  }

  // 2. Exact RFC Message-ID match via In-Reply-To / References
  if (refSet.size > 0) {
    const byMsgId = recipients.find((r) => {
      const rfc = normalizeMsgId(r.rfc_message_id);
      const mid = normalizeMsgId(r.message_id);
      return (rfc && refSet.has(rfc)) || (mid && refSet.has(mid));
    });
    if (byMsgId) return byMsgId;
  }

  // 3. Fallback: match sender email + Re: subject against most recent sent email to that recipient
  const fromEmail = String(reply.fromEmail || '').trim().toLowerCase();
  const replySubj = normalizeSubject(reply.subject);
  if (fromEmail) {
    const sameEmail = recipients
      .filter((r) => r.email.toLowerCase() === fromEmail)
      .sort((a, b) => new Date(b.sent_at || 0) - new Date(a.sent_at || 0));

    if (sameEmail.length === 1) {
      return sameEmail[0];
    }
    if (sameEmail.length > 1 && replySubj) {
      const bySubj = sameEmail.find((r) => normalizeSubject(r.rendered_subject) === replySubj);
      if (bySubj) return bySubj;
      return sameEmail[0];
    }
  }

  return null;
}

function isBounceMessage(reply) {
  const from = String(reply.fromEmail || '').toLowerCase();
  const subj = String(reply.subject || '').toLowerCase();
  return (
    from.startsWith('mailer-daemon@') ||
    from.startsWith('postmaster@') ||
    subj.includes('delivery status notification (failure)') ||
    subj.includes('undeliverable') ||
    subj.includes('mail delivery failed') ||
    subj.includes('failure notice')
  );
}

// Returns false when this reply was already saved (or its campaign has been deleted).
async function recordReplyMatch(recipient, reply) {
  const receivedAt = reply.receivedAt || new Date().toISOString();
  const snippet = reply.snippet || (reply.text || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  const bounce = isBounceMessage(reply) ? 1 : 0;

  return transaction(async (tx) => {
    if (!(await lockCampaign(recipient.campaign_id, tx))) return false;

    const saved = await tx.reply.createMany({
      data: [
        {
          campaign_id: recipient.campaign_id,
          recipient_id: recipient.id,
          from_email: reply.fromEmail,
          from_name: reply.fromName || recipient.name || '',
          subject: reply.subject || `Re: ${recipient.rendered_subject}`,
          snippet,
          body_text: reply.text || snippet,
          body_html: reply.html || '',
          message_id: reply.messageId,
          in_reply_to: reply.inReplyTo || '',
          thread_id: reply.threadId || recipient.thread_id || '',
          received_at: receivedAt,
          is_bounce: bounce
        }
      ],
      skipDuplicates: true
    });
    if (saved.count === 0) return false;

    const where = { id: recipient.id };
    if (bounce) {
      await tx.recipient.update({ where, data: { status: 'failed', error_message: snippet } });
    } else {
      await tx.recipient.update({
        where,
        data: { status: 'replied', reply_count: { increment: 1 }, last_reply_snippet: snippet }
      });
      await tx.recipient.updateMany({ where: { ...where, replied_at: null }, data: { replied_at: receivedAt } });
    }

    await recalculateCampaignCounters(recipient.campaign_id, tx);
    return true;
  });
}

let syncInProgress = null;

// The timer and the "Check for replies" button can overlap; they then share one run.
function syncReplies() {
  if (!syncInProgress) {
    syncInProgress = runSync().finally(() => {
      syncInProgress = null;
    });
  }
  return syncInProgress;
}

async function runSync() {
  const db = getDb();
  const globalSettings = await getAllSettings(db);
  const mode = globalSettings.provider_mode || 'demo';

  const sentRecipients = (
    await db.recipient.findMany({
      where: { status: { in: ['sent', 'replied'] }, campaign: { provider_mode: { not: 'demo' } } },
      include: { campaign: { select: { sender_account_id: true, provider_mode: true } } },
      orderBy: [{ sent_at: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }]
    })
  ).map(({ campaign, ...r }) => ({
    ...r,
    sender_account_id: campaign.sender_account_id,
    campaign_provider_mode: campaign.provider_mode
  }));

  if (sentRecipients.length === 0 && mode === 'demo') {
    const demoCount = await db.recipient.count({ where: { status: { in: ['sent', 'replied'] } } });
    const now = new Date().toISOString();
    await updateSettings({ last_reply_sync_at: now }, db);
    return {
      ok: true,
      mode: 'demo',
      newReplies: 0,
      checked: demoCount,
      syncedAt: now,
      note: 'Demo mode active. Use "Simulate Reply" on any sent recipient to test reply tracking.'
    };
  }

  if (sentRecipients.length === 0) {
    const now = new Date().toISOString();
    await updateSettings({ last_reply_sync_at: now }, db);
    return { ok: true, mode, newReplies: 0, checked: 0, syncedAt: now };
  }

  // Group live recipients by sender_account_id (or legacy null -> global/mode)
  const groups = new Map();
  for (const r of sentRecipients) {
    const key = r.sender_account_id ? `acct:${r.sender_account_id}` : `legacy:${r.campaign_provider_mode}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  let newReplies = 0;
  let totalChecked = 0;
  const errors = [];

  for (const [groupKey, groupRecipients] of groups.entries()) {
    const first = groupRecipients[0];
    const account = first.sender_account_id ? await getSenderAccountById(first.sender_account_id, db) : null;
    const settings = account
      ? accountToProviderSettings(account, globalSettings)
      : { ...globalSettings, provider_mode: first.campaign_provider_mode || mode };

    const effectiveMode = settings.provider_mode;
    if (!effectiveMode || effectiveMode === 'demo') continue;

    try {
      let incoming = [];
      if (effectiveMode === 'app_password') {
        const oldestSent = groupRecipients[groupRecipients.length - 1]?.sent_at;
        const sinceDate = oldestSent
          ? new Date(new Date(oldestSent).getTime() - 24 * 60 * 60 * 1000)
          : new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
        incoming = await gmailProvider.fetchRepliesViaImap(settings, sinceDate);
      } else if (effectiveMode === 'oauth2') {
        const threadIds = groupRecipients
          .map((r) => r.thread_id)
          .filter((id) => id && !id.startsWith('thread-'));
        if (threadIds.length > 0) {
          incoming = await gmailProvider.fetchRepliesViaGmailApi(settings, threadIds);
        }
      } else if (effectiveMode === 'outlook_oauth2') {
        const convIds = groupRecipients.map((r) => r.thread_id).filter(Boolean);
        incoming = await outlookProvider.fetchRepliesViaMicrosoftGraph(settings, convIds);
      } else if (effectiveMode === 'smtp_pop3') {
        const proto = (settings.inbound_protocol || 'pop3').toLowerCase();
        if (proto === 'imap') {
          const oldestSent = groupRecipients[groupRecipients.length - 1]?.sent_at;
          const sinceDate = oldestSent
            ? new Date(new Date(oldestSent).getTime() - 24 * 60 * 60 * 1000)
            : new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
          incoming = await gmailProvider.fetchRepliesViaImap(settings, sinceDate);
        } else {
          incoming = await gmailProvider.fetchRepliesViaPop3(settings);
        }
      }

      totalChecked += incoming.length;
      for (const reply of incoming) {
        const matched = matchReplyToRecipient(reply, groupRecipients);
        if (matched) {
          const inserted = await recordReplyMatch(matched, reply);
          if (inserted) newReplies += 1;
        }
      }
    } catch (err) {
      errors.push(`${account?.label || groupKey}: ${err.message}`);
    }
  }

  if (errors.length === groups.size && errors.length > 0) {
    throw new Error(errors.join(' | '));
  }

  const syncedAt = new Date().toISOString();
  await updateSettings({ last_reply_sync_at: syncedAt }, db);

  return {
    ok: true,
    mode: groups.size > 1 ? 'multi' : mode,
    newReplies,
    checked: totalChecked,
    syncedAt,
    warnings: errors.length ? errors : undefined
  };
}

async function simulateReply(recipientId, bodyText) {
  const db = getDb();
  const recipient = await db.recipient.findUnique({ where: { id: toId(recipientId) } });
  if (!recipient) {
    throw new Error('Recipient not found');
  }

  const message = bodyText?.trim() ||
    `Hi! Thanks for reaching out. Yes, I would love to connect and discuss this further. Best, ${recipient.name || recipient.email.split('@')[0]}`;

  const replyObj = {
    messageId: `<sim-reply-${crypto.randomUUID()}@demo.gmail.com>`,
    inReplyTo: recipient.rfc_message_id || recipient.message_id || '',
    references: [recipient.rfc_message_id || recipient.message_id].filter(Boolean),
    threadId: recipient.thread_id || '',
    fromEmail: recipient.email,
    fromName: recipient.name || '',
    subject: `Re: ${recipient.rendered_subject || 'Your email'}`,
    text: message,
    html: `<p>${message.replace(/\n/g, '<br/>')}</p>`,
    snippet: message.replace(/\s+/g, ' ').slice(0, 220),
    receivedAt: new Date().toISOString()
  };

  await recordReplyMatch(recipient, replyObj);
  return { ok: true, reply: replyObj };
}

module.exports = {
  syncReplies,
  simulateReply,
  matchReplyToRecipient,
  recordReplyMatch,
  isBounceMessage
};
