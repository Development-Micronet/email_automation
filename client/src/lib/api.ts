import type {
  Attachment,
  Campaign,
  CampaignDetail,
  Contact,
  Dashboard,
  Person,
  RecentOpen,
  RenderedEmail,
  Reply,
  Role,
  SenderAccount,
  SessionStatus,
  Settings,
  SyncResult,
  TeamMember,
  Template,
  Thread,
  User,
} from "@/lib/types"

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "ApiError"
    this.status = status
  }
}

/** The server says nobody is signed in any more. The app shows the sign-in page. */
export class SessionEndedError extends ApiError {}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

async function send(url: string, init: RequestInit): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch {
    throw new ApiError(
      "Can’t reach MailPulse. Check that it is still running, then try again.",
      0
    )
  }
  const data = (await res.json().catch(() => ({}))) as {
    error?: string
    message?: string
    code?: string
  }
  if (res.ok) return data
  const message =
    data.error || data.message || `Something went wrong (error ${res.status}).`
  if (res.status === 401 && data.code === "AUTH_REQUIRED") {
    throw new SessionEndedError(message, 401)
  }
  throw new ApiError(message, res.status)
}

function get<T>(url: string) {
  return send(url, {}) as Promise<T>
}

function write<T>(method: "POST" | "PUT" | "DELETE", url: string, body?: unknown) {
  return send(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as Promise<T>
}

async function uploadFile(file: File) {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new ApiError(`${file.name} is larger than 25 MB.`, 400)
  }
  return (await send("/api/uploads", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Filename": encodeURIComponent(file.name || "attachment"),
      "X-Mime-Type": file.type || "application/octet-stream",
    },
    body: file,
  })) as Attachment
}

export interface TemplateInput {
  name: string
  category: string
  subject: string
  body_html: string
  attachments: Attachment[]
}

export interface ContactInput {
  email: string
  name: string
  company: string
  role: string
}

export interface CampaignInput {
  name: string
  template_id: number
  sender_account_id?: number
  cc: string
  bcc: string
  reply_to: string
  attachments: Attachment[]
  delay_ms: number
  recipients: Person[]
  start_immediately: boolean
}

export interface AccountInput {
  label: string
  provider_type: string
  email: string
  sender_name: string
  smtp_host: string
  smtp_port: number
  smtp_secure: boolean
  smtp_user: string
  password: string
  inbound_protocol: string
  inbound_host: string
  inbound_port: number
  inbound_secure: boolean
}

export interface SettingsInput {
  google_client_id?: string
  google_client_secret?: string
  google_redirect_uri?: string
  auto_sync_minutes?: string
  default_delay_ms?: string
  public_base_url?: string
}

export const api = {
  session: {
    status: () => get<SessionStatus>("/api/session/status"),
    login: (input: { email: string; password: string; remember: boolean }) =>
      write<{ user: User }>("POST", "/api/session/login", input),
    setup: (input: { name: string; email: string; password: string }) =>
      write<{ user: User }>("POST", "/api/session/setup", input),
    logout: () => write("POST", "/api/session/logout", {}),
    changePassword: (input: { current_password: string; new_password: string }) =>
      write("POST", "/api/session/password", input),
  },

  dashboard: () => get<Dashboard>("/api/dashboard"),
  recentOpens: () => get<RecentOpen[]>("/api/opens/recent"),

  uploadFiles: async (files: File[]) => {
    const uploaded: Attachment[] = []
    for (const file of files) uploaded.push(await uploadFile(file))
    return uploaded
  },

  templates: {
    list: () => get<Template[]>("/api/templates"),
    create: (input: TemplateInput) => write<Template>("POST", "/api/templates", input),
    update: (id: number, input: TemplateInput) =>
      write<Template>("PUT", `/api/templates/${id}`, input),
    duplicate: (id: number) => write<Template>("POST", `/api/templates/${id}/duplicate`),
    remove: (id: number) => write("DELETE", `/api/templates/${id}`),
    preview: (input: {
      subject: string
      body_html: string
      variables: Record<string, string>
    }) => write<RenderedEmail>("POST", "/api/templates/preview", input),
  },

  contacts: {
    list: () => get<Contact[]>("/api/contacts"),
    create: (input: ContactInput) => write("POST", "/api/contacts", input),
    update: (id: number, input: ContactInput) =>
      write<Contact>("PUT", `/api/contacts/${id}`, input),
    remove: (id: number) => write("DELETE", `/api/contacts/${id}`),
    readCsv: (csv: string, saveToContacts: boolean) =>
      write<{ count: number; recipients: Person[] }>(
        "POST",
        "/api/contacts/import-csv",
        { csv, saveToContacts }
      ),
  },

  campaigns: {
    list: () => get<Campaign[]>("/api/campaigns"),
    detail: (id: number) => get<CampaignDetail>(`/api/campaigns/${id}`),
    create: (input: CampaignInput) => write<Campaign>("POST", "/api/campaigns", input),
    start: (id: number) => write("POST", `/api/campaigns/${id}/start`),
    pause: (id: number) => write("POST", `/api/campaigns/${id}/pause`),
    remove: (id: number) => write("DELETE", `/api/campaigns/${id}`),
    reportUrl: (id: number) => `/api/campaigns/${id}/export`,
  },

  replies: {
    list: (search: string) =>
      get<Reply[]>(
        `/api/replies${search ? `?search=${encodeURIComponent(search)}` : ""}`
      ),
    sync: () => write<SyncResult>("POST", "/api/replies/sync"),
  },

  recipients: {
    thread: (id: number) => get<Thread>(`/api/recipients/${id}/thread`),
    fakeReply: (id: number) =>
      write("POST", `/api/recipients/${id}/simulate-reply`, {}),
  },

  settings: {
    get: () => get<Settings>("/api/settings"),
    update: (input: SettingsInput) => write("PUT", "/api/settings", input),
    test: () => write<{ message: string }>("POST", "/api/settings/test-connection"),
    connectGoogle: () => get<{ url: string }>("/api/auth/google"),
    disconnectGoogle: () => write("POST", "/api/auth/google/disconnect"),
  },

  accounts: {
    list: () => get<SenderAccount[]>("/api/accounts"),
    create: (input: AccountInput) =>
      write<SenderAccount>("POST", "/api/accounts", input),
    update: (id: number, input: AccountInput) =>
      write<SenderAccount>("PUT", `/api/accounts/${id}`, input),
    remove: (id: number) => write("DELETE", `/api/accounts/${id}`),
    makeDefault: (id: number) => write("POST", `/api/accounts/${id}/default`),
    test: (id: number) => write<{ message: string }>("POST", `/api/accounts/${id}/test`),
    connect: (id: number, provider: "google" | "microsoft") =>
      get<{ url: string }>(`/api/accounts/${id}/auth/${provider}`),
  },

  team: {
    list: () => get<TeamMember[]>("/api/users"),
    add: (input: { name: string; email: string; password: string; role: Role }) =>
      write("POST", "/api/users", input),
    resetPassword: (id: number, password: string) =>
      write("POST", `/api/users/${id}/reset-password`, { password }),
    remove: (id: number) => write("DELETE", `/api/users/${id}`),
  },
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again."
}
