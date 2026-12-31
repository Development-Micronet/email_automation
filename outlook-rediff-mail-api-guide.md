# Outlook & Rediff Mail API Integration Guide

This document summarizes the API options, custom domain support, and pricing details for integrating with **Microsoft Outlook** and **Rediff Mail**.

---

## 1. Microsoft Outlook API (Microsoft Graph API)

Microsoft Outlook provides programmatic access through the **Microsoft Graph API** (`https://graph.microsoft.com/`), which replaces the older decommissioned Outlook REST APIs (v1.0 and v2.0).

### Key Capabilities
* **Mail:** Read, draft, send, reply, forward, search, organize folders, and categorize messages.
* **Calendar:** View, create, update, and delete events, as well as check meeting availability.
* **Contacts & People:** Access and manage user contacts, contact folders, and organizational people data.
* **Settings & Notifications:** Update automatic replies (out-of-office), check working hours, and subscribe to webhook push notifications.
* **Client Add-ins:** For plugins running inside the Outlook client interface itself, Microsoft also offers the **Outlook Add-in JavaScript API** (`Office.js`).

### Using Custom Email Domains with Microsoft Graph
* **Microsoft 365 Business / Enterprise (Supported):** Works natively if your custom domain is verified in the Microsoft 365 Admin Center and hosted on Exchange Online.
* **Personal Microsoft Accounts (Not Supported for New Domains):** Microsoft discontinued adding custom domains to personal Outlook.com accounts.
* **Third-Party Email Hosts (Not Supported):** If your mailbox is hosted elsewhere (such as Rediff, Google Workspace, or cPanel), you cannot use the Microsoft Graph API—even if you add the account to the Outlook desktop or mobile app.

---

## 2. Rediff Mail Integration (IMAP / SMTP)

If your email is hosted on Rediff (Rediffmail Pro, Enterprise, or free personal `@rediffmail.com`), **you cannot use the Outlook / Microsoft Graph API**, as your emails reside on Rediff's servers rather than Microsoft's cloud.

Because Rediff does not provide a public REST API for reading or sending individual user emails, integration is done using standard **IMAP/POP3** and **SMTP** protocols.

### Server Connection Details

| Account Type | Protocol | Server Hostname | Port | Security | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Rediffmail Pro / Enterprise** (Custom Domain) | **IMAP** (Read/Sync) | `imap.rediffmailpro.com` | `993` | SSL | Admin may need to enable IMAP sync in the admin panel. |
| **Rediffmail Pro / Enterprise** (Custom Domain) | **SMTP** (Send) | `smtp.rediffmailpro.com` | `587` or `465` | SSL/TLS | Requires authentication with full email and password. |
| **Free Personal** (`@rediffmail.com`) | **POP3** (Download) | `pop.rediffmail.com` | `995` | SSL | IMAP is not supported on free personal accounts. |
| **Free Personal** (`@rediffmail.com`) | **SMTP** (Send) | `smtp.rediffmail.com` | `587` or `465` | SSL/TLS | Requires authentication. |

### Alternative for Microsoft Graph Usage
If you strictly require the Microsoft Graph API, you would need to either:
1. Migrate your custom domain's MX records from Rediff to **Microsoft 365**.
2. Set up auto-forwarding from your Rediff mailbox to an Outlook or Microsoft 365 mailbox.

---

## 3. Pricing & Cost Breakdown

* **IMAP / SMTP / POP3 Access on Rediff:** **Free.** There are no per-request or extra API usage fees.
  * **Rediffmail Pro / Enterprise:** Full IMAP and SMTP access is included at no extra charge as part of your existing business plan (plans start around ₹270/year per user).
  * **Free Personal Rediffmail:** SMTP and POP3 access are included for free; IMAP is unavailable.
* **Microsoft Graph API:** **Free** to make API calls, provided the target mailbox is a standard personal `@outlook.com` account or has an active Microsoft 365 license.
