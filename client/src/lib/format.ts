import type { CampaignStatus, RecipientStatus, Reply } from "@/lib/types"

const dateTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
})

export function formatDate(iso: string | null | undefined) {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : dateTime.format(date)
}

/** "2026-12-24" as "24 Dec". The server groups by UTC day, so it is read back as one. */
const dayOnly = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
})

export function formatDay(day: string) {
  return dayOnly.format(new Date(`${day}T00:00:00Z`))
}

export function timeAgo(iso: string | null | undefined) {
  if (!iso) return ""
  const diff = Date.now() - new Date(iso).getTime()
  if (Number.isNaN(diff)) return ""
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${count(hours, "hour")} ago`
  return `${count(Math.floor(hours / 24), "day")} ago`
}

export function percent(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 100) : 0
}

const numbers = new Intl.NumberFormat()

export function formatNumber(value: number) {
  return numbers.format(value)
}

/** count(1, "reply", "replies") is "1 reply". */
export function count(n: number, one: string, many = `${one}s`) {
  return `${formatNumber(n)} ${n === 1 ? one : many}`
}

export function people(n: number) {
  return count(n, "person", "people")
}

export function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function sendingTime(emails: number, secondsBetween: number) {
  const seconds = Math.max(0, emails - 1) * secondsBetween
  if (seconds < 60) return "less than a minute"
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return `about ${count(minutes, "minute")}`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `about ${count(hours, "hour")}${rest ? ` ${count(rest, "minute")}` : ""}`
}

export const CAMPAIGN_STATUS: Record<CampaignStatus, string> = {
  draft: "Not started",
  running: "Sending now",
  paused: "Paused",
  completed: "Finished",
  cancelled: "Stopped",
  failed: "Couldn’t send",
}

export const RECIPIENT_STATUS: Record<RecipientStatus, string> = {
  queued: "Waiting to send",
  sending: "Sending…",
  sent: "Sent",
  replied: "Replied",
  failed: "Couldn’t send",
}

/** Automatic "not delivered" messages arrive in the inbox like replies do. */
export function isBounce(reply: Pick<Reply, "is_bounce" | "from_email" | "subject">) {
  return (
    Boolean(reply.is_bounce) ||
    reply.from_email.toLowerCase().startsWith("mailer-daemon@") ||
    reply.subject.toLowerCase().includes("delivery status notification (failure)")
  )
}

export function initial(text: string) {
  return ([...text.trim()][0] ?? "?").toUpperCase()
}
