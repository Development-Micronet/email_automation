import { Badge } from "@/components/ui/badge"
import { CAMPAIGN_STATUS, RECIPIENT_STATUS } from "@/lib/format"
import type { CampaignStatus, RecipientStatus } from "@/lib/types"

const CAMPAIGN_TONE = {
  draft: "neutral",
  running: "info",
  paused: "warning",
  completed: "success",
  cancelled: "neutral",
  failed: "danger",
} as const

const RECIPIENT_TONE = {
  queued: "neutral",
  sending: "info",
  sent: "info",
  replied: "success",
  failed: "danger",
} as const

export function CampaignBadge({ status }: { status: CampaignStatus }) {
  return <Badge variant={CAMPAIGN_TONE[status]}>{CAMPAIGN_STATUS[status]}</Badge>
}

export function RecipientBadge({ status }: { status: RecipientStatus }) {
  return <Badge variant={RECIPIENT_TONE[status]}>{RECIPIENT_STATUS[status]}</Badge>
}
