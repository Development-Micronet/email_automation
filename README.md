# MailPulse — Gmail Automation & Reply Tracking Dashboard

A local full-stack Gmail automation web app for creating personalized email templates, sending bulk campaigns automatically to multiple Gmail recipients, and tracking replies on a live dashboard.

## Features

- **Template Studio**: Build reusable HTML email templates with dynamic personalization variables (`{{name}}`, `{{first_name}}`, `{{company}}`, `{{role}}`, `{{sender_name}}`, or custom CSV columns) and live preview.
- **Automated Bulk Sender**: Import recipients via CSV or paste lists, preview each personalized email, configure throttling delays between sends, and launch/pause/resume campaigns.
- **Reply Tracking Dashboard**:
  - Real-time KPIs: Emails Sent, People Replied, Reply Rate (%), Unread Replies, Queued/Failed.
  - 14-day Sent vs Replies activity chart.
  - Campaign drill-down with recipient status filtering (`Replied`, `Sent`, `Queued`, `Failed`) and CSV export.
  - Slide-over email thread viewer showing both your sent message and all incoming replies.
- **Four Connection Modes & Multi-Account Sending**:
  1. **Demo Sandbox**: Test templates, bulk campaigns, and simulated replies safely without sending real emails.
  2. **Gmail API (Google OAuth2)**: Official Google OAuth2 integration with native Gmail `threadId` reply tracking.
  3. **Gmail App Password (SMTP + IMAP)**: Connect any Gmail account using a 16-character Google App Password (`smtp.gmail.com` + `imap.gmail.com`).
  4. **Microsoft Outlook / 365 (Graph API OAuth2)**: Connect personal `@outlook.com` / `@hotmail.com` or Microsoft 365 Business mailboxes via Microsoft Graph (`Mail.Send`, `Mail.Read`) with `conversationId` reply tracking.
  5. **Rediffmail / Custom SMTP + IMAP/POP3**: Built-in presets for **Rediffmail Free** (`smtp.rediffmail.com:465` + `pop.rediffmail.com:995`) and **Rediffmail Pro / Enterprise** (`smtp.rediffmailpro.com:465` + `imap.rediffmailpro.com:993`).

## Sign-in and roles

The **first time** you open MailPulse it asks you to create an administrator account. Nobody can see anything until they sign in. The server checks the role on every request, not only in the menu.

| | Administrator | User |
| --- | --- | --- |
| Pages | Dashboard, Users, Reports, Settings | Mail, Campaign, Home, Sent & results, Replies, Email templates, Contacts, Profile |
| Sends emails | No | Yes, only from the email accounts the administrator ticked |
| Sees | Everyone's numbers: who sent what to whom, opens, reply counts | Only their own mail, replies, templates and contacts |

- **Connect email accounts** under **Settings** (**Add Gmail accounts** takes several at once, each with its own app password), then add people under **Users** and tick the accounts each one can send from.
- **Can email many people at once** is off for new users. Turning it on opens the step-by-step **Campaign** tab. Without it they write to one person at a time in **Mail**.
- Changes count from the next email on: taking an account away pauses anything still being sent from it.
- **Untick "Can sign in"** when someone leaves. That keeps their part of the reports. Deleting a user deletes their data too.
- When a user deletes something from **Sent & results**, the reports still count it.
- **Choose a user in Reports** to see their campaigns (with everyone in them), the single emails they wrote, every reply they got and the people they wrote to. Replies that users write in Gmail or another mail app are not recorded by MailPulse, so they are not shown.
- **Click a subject** to read the whole email, open its attachments, see when it was opened, and read every reply. Let your users know that administrators can read what they send and receive here.
- **Create contact** in Contacts adds one person or a whole CSV file. The file is shown first and saved only when you confirm. It can use commas, semicolons or tabs, and only an email column is needed.
- **Reports** can be filtered by user and period, and exported as CSV (opens in Excel). Every CSV download asks which columns to include and remembers the choice in that browser. Practice emails are left out unless you tick them. Dates in the files are in UTC.
- Passwords are stored hashed (scrypt), sessions use HttpOnly cookies, and 5 wrong sign-ins lock that account for 15 minutes.
- Forgot the admin password? Run `npm run create-admin` and enter the same email: it sets a new password.

## "Who opened my email" tracking

MailPulse adds a 1×1 invisible image to each email it sends. When the recipient's mail app loads it, the person shows as **Opened** (with count and time) on the campaign page and Home screen.

- It only works if the image can be reached from the internet: set **Settings → Know when someone opens your email** (or `PUBLIC_BASE_URL`) to a public https address. `localhost`/private addresses are ignored. If MailPulse runs on your own PC, use a tunnel (Cloudflare Tunnel, ngrok) or host it on a server.
- Opens are an estimate: people who block images aren't counted, and some apps (Apple Mail) pre-load images. A **reply** is the reliable signal.
- Hits within 8 seconds of sending are ignored as mail-server scanners.

## Going to production

1. Run behind HTTPS (reverse proxy or tunnel) and set `TRUST_PROXY=true` so cookies are marked `Secure`.
2. Back up both the PostgreSQL database (`pg_dump -Fc -U postgres -d mailpulse -f mailpulse.dump`) and `data/attachments`, which holds the attached files.
3. Never commit `.env`. If a credential was ever shared or committed, rotate it.

## Quick Start

> 📖 **Full Visual Guide:** See [USER_MANUAL.md](USER_MANUAL.md) for a complete step-by-step user manual with screenshots.

MailPulse keeps its data in **PostgreSQL** (13 or newer), so install that first.

```bash
npm install
# copy .env.example to .env and fill in DB_PASSWORD
npm start
```

Open **http://localhost:3000** in your browser.

## Database

The connection lives in `.env`:

| Variable | Meaning | Default |
| --- | --- | --- |
| `DB_HOST` | Server | `localhost` |
| `DB_PORT` | Port | `5432` |
| `DB_NAME` | Database name | `mailpulse` |
| `DB_USER` | Database user | `postgres` |
| `DB_PASSWORD` | That user's password | none |

If the password contains `#` or spaces, put it in quotes: `DB_PASSWORD='my #1 password'`.

Fill in `DB_PASSWORD` and start MailPulse. The first start creates the database, plus an empty `<DB_NAME>_test` one for the automated tests, and copies everything from the older SQLite file (`data/automation.db`) if there is one. That file is only read, and stays as a backup. If the copy fails, no data is saved and the next start tries again.

Prefer a separate, limited database user? Set `DB_USER=mailpulse`, leave `DB_PASSWORD` empty and run `npm run db:setup` once. It asks for your PostgreSQL administrator password, creates that user, and saves its password in `.env`.

The app talks to the database through **Prisma** (version 7):

- The tables are described in `prisma/schema.prisma`, and every change to them is kept in `prisma/migrations`. MailPulse applies new ones by itself when it starts.
- To change a table, edit `prisma/schema.prisma`, then run `npm run db:migrate -- --name what_changed`. Use a development database for this, not your live one.
- `npm run db:studio` opens Prisma Studio, where you can browse and edit the data in your browser.

For a hosted database that gives you one long address, set `DATABASE_URL` instead. It is used in place of the `DB_` settings.

## Connecting Your Real Gmail Account

1. Go to **Gmail Setup** in the left sidebar.
2. **Option A — App Password (Easiest)**:
   - Enable 2-Step Verification on your Google Account.
   - Generate a 16-character App Password under **Google Account → Security → App passwords**.
   - Select **Gmail App Password (SMTP + IMAP)**, enter your Gmail address and App Password, save, and click **Test Connection**.
3. **Option B — Google OAuth2 (Gmail API)**:
   - Create OAuth credentials in Google Cloud Console with the Gmail API enabled and redirect URI `http://localhost:3000/api/auth/google/callback`.
   - Enter Client ID & Client Secret in **Gmail Setup** and click **Connect with Google**.

## Running Tests

Tests use the separate `<DB_NAME>_test` database (or `TEST_DB_NAME`), never your real one.

```bash
npm test
```
