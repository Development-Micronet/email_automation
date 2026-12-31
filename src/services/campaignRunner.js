const {
  getDb,
  getAllSettings,
  recalculateCampaignCounters,
  getSenderAccountById,
  accountToProviderSettings,
  whyBlocked
} = require('../db');
const { toId } = require('../prisma');
const { renderTemplate } = require('./templateEngine');
const gmailProvider = require('./gmailProvider');
const tracking = require('./tracking');

const activeCampaignLoops = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Start, pause, cancel and finish of one campaign run one after another, so the saved status
// always matches the last button pressed.
const queues = new Map();
function inOrder(id, task) {
  const next = (queues.get(id) || Promise.resolve()).then(task);
  const settled = next.catch(() => {});
  queues.set(id, settled);
  settled.then(() => {
    if (queues.get(id) === settled) queues.delete(id);
  });
  return next;
}

const isStopped = (control) => control.paused || control.cancelled;

// Takes the next waiting person. No two workers can take the same one: only the first
// to change "queued" into "sending" gets a count of 1 back.
async function claimNextRecipient(db, campaignId) {
  for (;;) {
    const next = await db.recipient.findFirst({
      where: { campaign_id: campaignId, status: 'queued' },
      orderBy: { id: 'asc' }
    });
    if (!next) return null;
    const claimed = await db.recipient.updateMany({
      where: { id: next.id, status: 'queued' },
      data: { status: 'sending' }
    });
    if (claimed.count === 1) return next;
  }
}

function finishCampaign(db, campaignId, control) {
  return inOrder(campaignId, async () => {
    if (isStopped(control)) return false;
    await recalculateCampaignCounters(campaignId);
    await db.campaign.updateMany({
      where: { id: campaignId },
      data: { status: 'completed', completed_at: new Date().toISOString() }
    });
    // Removed inside the queue, so a start that comes right after begins a fresh run.
    activeCampaignLoops.delete(campaignId);
    return true;
  });
}

async function processCampaign(campaignId, control) {
  const db = getDb();

  try {
    while (!isStopped(control)) {
      const campaign = await db.campaign.findUnique({ where: { id: campaignId }, include: { template: true } });
      if (!campaign) break;

      if (await whyBlocked(campaign, db)) {
        await pauseCampaign(campaignId);
        break;
      }

      const nextRecipient = await claimNextRecipient(db, campaignId);
      if (!nextRecipient) {
        if (await finishCampaign(db, campaignId, control)) break;
        continue;
      }

      if (isStopped(control)) {
        await db.recipient.updateMany({ where: { id: nextRecipient.id }, data: { status: 'queued' } });
        continue;
      }

      const globalSettings = await getAllSettings(db);
      const account = campaign.sender_account_id
        ? await getSenderAccountById(campaign.sender_account_id, db)
        : null;
      const settings = account ? accountToProviderSettings(account, globalSettings) : globalSettings;
      const { template } = campaign;

      let vars = {};
      try {
        vars = JSON.parse(nextRecipient.variables_json || '{}');
      } catch {
        vars = {};
      }

      const defaults = {
        email: nextRecipient.email,
        name: nextRecipient.name || vars.name || nextRecipient.email.split('@')[0],
        sender_name: settings.sender_name || settings.gmail_user || 'Your Team'
      };

      const subjectTpl = campaign.subject_override || template?.subject || '(No Subject)';
      const htmlTpl = campaign.body_html_override || template?.body_html || '';
      const textTpl = campaign.body_html_override ? '' : (template?.body_text || '');

      const rendered = renderTemplate(
        { subject: subjectTpl, bodyHtml: htmlTpl, bodyText: textTpl },
        vars,
        defaults
      );

      let attachments = [];
      try {
        attachments = JSON.parse(campaign.attachments_json || '[]');
      } catch {
        attachments = [];
      }

      const trackingToken = await tracking.ensureToken(db, nextRecipient);
      const baseUrl = tracking.getPublicBaseUrl(globalSettings);

      let result = null;
      let sendError = null;
      try {
        result = await gmailProvider.sendEmail(
          {
            to: nextRecipient.email,
            cc: campaign.cc || '',
            bcc: campaign.bcc || '',
            replyTo: campaign.reply_to || '',
            subject: rendered.subject,
            html: tracking.injectPixel(rendered.html, trackingToken, baseUrl),
            text: rendered.text,
            attachments
          },
          settings
        );
      } catch (err) {
        sendError = err;
      }

      const outcome = result
        ? {
            status: 'sent',
            message_id: result.messageId || '',
            rfc_message_id: result.rfcMessageId || '',
            thread_id: result.threadId || '',
            sent_at: new Date().toISOString(),
            error_message: ''
          }
        : { status: 'failed', error_message: sendError?.message || 'Failed to send email' };
      // updateMany: the campaign may have been deleted meanwhile, which is fine.
      await db.recipient.updateMany({
        where: { id: nextRecipient.id },
        data: { ...outcome, rendered_subject: rendered.subject, rendered_html: rendered.html }
      });

      await recalculateCampaignCounters(campaignId);

      // Check if there are still queued recipients before sleeping
      const remaining = await db.recipient.count({ where: { campaign_id: campaignId, status: 'queued' } });

      if (remaining > 0 && !isStopped(control)) {
        const baseDelay = Math.max(0, Number(campaign.delay_ms ?? settings.default_delay_ms ?? 2500));
        if (baseDelay > 0) {
          // Add ±25% natural jitter when throttling so automated sends don't fire on an exact machine clock
          const jitter = baseDelay >= 500 ? Math.round((Math.random() * 0.5 - 0.25) * baseDelay) : 0;
          await sleep(Math.max(0, baseDelay + jitter));
        }
      }
    }
  } finally {
    if (activeCampaignLoops.get(campaignId) === control) activeCampaignLoops.delete(campaignId);
  }
}

function startCampaign(campaignId) {
  const db = getDb();
  const id = toId(campaignId);

  return inOrder(id, async () => {
    const campaign = await db.campaign.findUnique({ where: { id } });
    if (!campaign) {
      throw new Error('Campaign not found');
    }
    const blocked = await whyBlocked(campaign, db);
    if (blocked) throw new Error(blocked);

    const settings = await getAllSettings(db);
    const account = campaign.sender_account_id
      ? await getSenderAccountById(campaign.sender_account_id, db)
      : null;
    const effectiveMode = account ? account.provider_type : settings.provider_mode || 'demo';

    await db.campaign.updateMany({
      where: { id },
      data: {
        status: 'running',
        provider_mode: effectiveMode,
        started_at: campaign.started_at ?? new Date().toISOString()
      }
    });

    // Paused a moment ago and still finishing the last email: let that same run carry on.
    const current = activeCampaignLoops.get(id);
    if (current) {
      current.paused = false;
      current.cancelled = false;
      return { alreadyRunning: true };
    }

    const control = { paused: false, cancelled: false };
    activeCampaignLoops.set(id, control);

    // Runs in the background; the request does not wait for it.
    processCampaign(id, control).catch(async (err) => {
      console.error(`Campaign ${id} runner error:`, err.message);
      try {
        await db.campaign.updateMany({ where: { id }, data: { status: 'failed' } });
      } catch (e) {
        console.error(`Campaign ${id} could not be marked as failed:`, e.message);
      }
    });

    return { started: true };
  });
}

function stopCampaign(campaignId, flag, status) {
  const db = getDb();
  const id = toId(campaignId);
  // Stop sending right away, before waiting for the database.
  const running = activeCampaignLoops.get(id);
  if (running) running[flag] = true;

  return inOrder(id, async () => {
    const control = activeCampaignLoops.get(id);
    if (control) control[flag] = true;
    await db.campaign.updateMany({ where: { id }, data: { status } });
    return { [flag]: true };
  });
}

const pauseCampaign = (campaignId) => stopCampaign(campaignId, 'paused', 'paused');
const cancelCampaign = (campaignId) => stopCampaign(campaignId, 'cancelled', 'cancelled');

function isCampaignRunning(campaignId) {
  return activeCampaignLoops.has(Number(campaignId));
}

module.exports = {
  startCampaign,
  pauseCampaign,
  cancelCampaign,
  isCampaignRunning
};
