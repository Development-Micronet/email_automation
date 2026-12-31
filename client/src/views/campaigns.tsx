import { useMutation } from "@tanstack/react-query"
import { SendIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { CampaignTable } from "@/components/campaign-table"
import { useConfirm } from "@/components/confirm"
import { Page } from "@/components/page"
import { QueryError } from "@/components/query-error"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { useCampaigns } from "@/hooks/use-data"
import { api } from "@/lib/api"
import { refreshResults } from "@/lib/query-client"
import { useRoute } from "@/lib/router"
import type { Campaign } from "@/lib/types"
import { CampaignDetailView } from "@/views/campaign-detail"

function CampaignList() {
  const { data, error, refetch } = useCampaigns()
  const confirm = useConfirm()
  const remove = useMutation({
    mutationFn: api.campaigns.remove,
    onSuccess: () => {
      toast.success("Campaign deleted.")
      return refreshResults()
    },
  })

  const askToRemove = async (campaign: Campaign) => {
    const sure = await confirm({
      title: `Delete “${campaign.name}”?`,
      body: "Its results, opens and replies are removed from MailPulse. Emails that were already sent can’t be taken back.",
      confirm: "Delete campaign",
      danger: true,
    })
    if (sure) remove.mutate(campaign.id)
  }

  return (
    <Page
      title="Sent & results"
      description="Everything you’ve sent. Click a name to see each person’s result."
    >
      <div className="overflow-hidden rounded-xl border">
        {data ? (
          data.length ? (
            <CampaignTable
              campaigns={data}
              actions={(campaign) => (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${campaign.name}`}
                  title="Delete"
                  onClick={() => void askToRemove(campaign)}
                >
                  <Trash2Icon />
                </Button>
              )}
            />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SendIcon />
                </EmptyMedia>
                <EmptyTitle>Nothing sent yet</EmptyTitle>
                <EmptyDescription>
                  Go to “Send emails” in the menu. The results appear here.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )
        ) : error ? (
          <QueryError error={error} onRetry={() => void refetch()} />
        ) : (
          <div className="flex flex-col gap-4 p-5">
            {[1, 2, 3].map((row) => (
              <Skeleton key={row} className="h-12" />
            ))}
          </div>
        )}
      </div>
    </Page>
  )
}

export function CampaignsView() {
  const { campaign } = useRoute()
  return campaign ? <CampaignDetailView id={campaign} /> : <CampaignList />
}
