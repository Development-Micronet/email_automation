import { CampaignBadge } from "@/components/status-badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatDate, formatNumber, percent } from "@/lib/format"
import { navigate } from "@/lib/router"
import type { Campaign } from "@/lib/types"

function Part({ value, whole }: { value: number; whole: number }) {
  return (
    <>
      {formatNumber(value)}{" "}
      <span className="text-xs text-muted-foreground">({percent(value, whole)}%)</span>
    </>
  )
}

export function CampaignTable({
  campaigns,
  actions,
}: {
  campaigns: Campaign[]
  actions?: (campaign: Campaign) => React.ReactNode
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>Campaign</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Sent</TableHead>
          <TableHead className="text-right">Opened</TableHead>
          <TableHead className="text-right">Replied</TableHead>
          <TableHead>Created</TableHead>
          {actions && (
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {campaigns.map((campaign) => (
          <TableRow key={campaign.id}>
            <TableCell className="min-w-56">
              <button
                type="button"
                className="rounded-sm text-left font-medium wrap-anywhere underline decoration-transparent underline-offset-4 outline-none hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => navigate({ view: "campaigns", campaign: campaign.id })}
              >
                {campaign.name}
              </button>
              <div className="text-xs text-muted-foreground">
                {campaign.template_name || "Deleted template"}, from{" "}
                {campaign.sender_email || campaign.sender_label || "practice mode"}
              </div>
            </TableCell>
            <TableCell>
              <CampaignBadge status={campaign.status} />
            </TableCell>
            <TableCell className="text-right whitespace-nowrap tabular-nums">
              {formatNumber(campaign.sent_count)} of {formatNumber(campaign.total_recipients)}
            </TableCell>
            <TableCell className="text-right whitespace-nowrap tabular-nums">
              <Part value={campaign.opened_count} whole={campaign.sent_count} />
            </TableCell>
            <TableCell className="text-right whitespace-nowrap tabular-nums">
              <Part value={campaign.replied_count} whole={campaign.sent_count} />
            </TableCell>
            <TableCell className="whitespace-nowrap">
              {formatDate(campaign.created_at)}
            </TableCell>
            {actions && <TableCell className="text-right">{actions(campaign)}</TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
