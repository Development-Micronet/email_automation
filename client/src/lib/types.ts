export type Role = "admin" | "member"

export interface User {
  id: number
  email: string
  name: string
  role: Role
}

export interface SessionStatus {
  setupRequired: boolean
  user: User | null
}

export interface TeamMember extends User {
  created_at: string
  last_login_at: string | null
}

export interface Attachment {
  id?: string
  originalName?: string
  filename: string
  mimeType?: string
  size?: number
  path?: string
  previewUrl?: string
}

export interface Template {
  id: number
  name: string
  subject: string
  body_html: string
  body_text: string
  category: string
  variables: string[]
  attachments: Attachment[]
  created_at: string
  updated_at: string
}

export interface RenderedEmail {
  subject: string
  html: string
  text: string
}

export interface Contact {
  id: number
  email: string
  name: string
  company: string
  role: string
  custom_fields: Record<string, unknown>
  created_at: string
}

/** Someone an email is going to. `variables` holds everything a {{placeholder}} can use. */
export interface Person {
  email: string
  name: string
  company: string
  role: string
  variables: Record<string, string>
}

export type ProviderType =
  | "demo"
  | "oauth2"
  | "outlook_oauth2"
  | "app_password"
  | "smtp_pop3"

export type CampaignStatus =
  | "draft"
  | "running"
  | "paused"
  | "completed"
  | "cancelled"
  | "failed"

export type RecipientStatus = "queued" | "sending" | "sent" | "replied" | "failed"

export interface Campaign {
  id: number
  name: string
  status: CampaignStatus
  template_name: string | null
  sender_label: string | null
  sender_email: string | null
  provider_mode: ProviderType
  cc: string
  bcc: string
  reply_to: string
  delay_ms: number
  total_recipients: number
  sent_count: number
  failed_count: number
  opened_count: number
  replied_count: number
  attachments?: Attachment[]
  created_at: string
}

export interface CampaignRecipient {
  id: number
  email: string
  name: string
  status: RecipientStatus
  error_message: string
  sent_at: string | null
  replied_at: string | null
  reply_count: number
  last_reply_snippet: string
  open_count: number
  first_opened_at: string | null
  last_opened_at: string | null
  rendered_subject: string
  rendered_html: string
}

export interface CampaignDetail {
  campaign: Campaign
  recipients: CampaignRecipient[]
}

export interface Reply {
  id: number
  recipient_id: number
  from_email: string
  from_name: string
  subject: string
  snippet: string
  body_text: string
  body_html: string
  received_at: string
  is_read: 0 | 1
  is_bounce: 0 | 1
  campaign_name?: string
  recipient_name?: string
}

export interface Thread {
  recipient: CampaignRecipient & { campaign_name: string }
  replies: Reply[]
}

export interface Kpis {
  totalCampaigns: number
  totalTemplates: number
  totalContacts: number
  totalRecipients: number
  totalSent: number
  totalReplied: number
  totalOpened: number
  openRate: number
  totalFailed: number
  totalQueued: number
  unreadReplies: number
  replyRate: number
}

export interface DayActivity {
  date: string
  sent: number
  replies: number
}

export interface TrackingStatus {
  enabled: boolean
  configured: boolean
  baseUrl: string
}

export interface Dashboard {
  kpis: Kpis
  campaigns: Campaign[]
  recentReplies: Reply[]
  timeline: DayActivity[]
  providerMode: ProviderType
  gmailUser: string
  lastReplySyncAt: string
  openTracking: TrackingStatus
  accountCount: number
}

export interface RecentOpen {
  recipient_id: number
  email: string
  name: string
  open_count: number
  last_opened_at: string
  campaign_name: string
}

export interface SenderAccount {
  id: number
  label: string
  provider_type: ProviderType
  email: string
  sender_name: string
  is_default: boolean
  has_password: boolean
  has_google_tokens: boolean
  has_microsoft_tokens: boolean
  smtp_host: string
  smtp_port: number
  smtp_secure: boolean
  smtp_user: string
  inbound_protocol: "imap" | "pop3"
  inbound_host: string
  inbound_port: number
  inbound_secure: boolean
}

export interface Settings {
  google_client_id: string
  has_google_secret: boolean
  google_redirect_uri: string
  has_google_tokens: boolean
  oauth_email: string
  gmail_user: string
  microsoft_client_id: string
  has_microsoft_secret: boolean
  auto_sync_minutes: number
  default_delay_ms: number
  public_base_url: string
  open_tracking: TrackingStatus
}

export interface SyncResult {
  mode: string
  newReplies: number
  syncedAt: string
  note?: string
  warnings?: string[]
}
