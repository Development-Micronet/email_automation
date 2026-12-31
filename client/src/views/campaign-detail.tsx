import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import {
  ArrowLeftIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
} from "lucide-react"
import { toast } from "sonner"

import { useConfirm } from "@/components/confirm"
import { useConversation } from "@/components/conversation"
import { BorderBeam } from "@/components/magicui/border-beam"
import { AnimatedBackground } from "@/components/motion-primitives/animated-background"
import { TextShimmer } from "@/components/motion-primitives/text-shimmer"
import { Page } from "@/components/page"
import { QueryError } from "@/components/query-error"
import { SearchInput } from "@/components/search-input"
import { CampaignBadge, RecipientBadge } from "@/components/status-badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { useCheckReplies } from "@/hooks/use-check-replies"
import { useCampaign } from "@/hooks/use-data"
import { useShowMore } from "@/hooks/use-show-more"
import { api } from "@/lib/api"
import { count, formatDate, formatNumber, people, percent, sendingTime } from "@/lib/format"
import { refreshResults } from "@/lib/query-client"
import { navigate } from "@/lib/router"
import type { Campaign, CampaignRecipient } from "@/lib/types"
import { cn } from "@/lib/utils"

const hasReplied = (person: CampaignRecipient) =>
  person.status === "replied" || person.reply_count > 0

const FILTERS: { id: string; label: string; matches: (p: CampaignRecipient) => boolean }[] = [
  { id: "all", label: "Everyone", matches: () => true },
  { id: "replied", label: "Replied", matches: hasReplied },
  {
    id: "opened",
    label: "Opened, no reply",
    matches: (person) => person.open_count > 0 && !hasReplied(person),
  },
  {
    id: "unopened",
    label: "Not opened",
    matches: (person) =>
      person.status === "sent" && !person.open_count && !hasReplied(person),
  },
  {
    id: "waiting",
    label: "Waiting to send",
    matches: ({ status }) => status === "queued" || status === "sending",
  },
  { id: "failed", label: "Couldn’t send", matches: ({ status }) => status === "failed" },
]

function Progress({ campaign }: { campaign: Campaign }) {
  const running = campaign.status === "running"
  const done = campaign.sent_count + campaign.failed_count
  const total = campaign.total_recipients
  const left = total - done
  return (
    <section
      aria-label="Progress"
      className="relative mb-5 rounded-xl border p-5"
    >
      {running && <BorderBeam />}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <CampaignBadge status={campaign.status} />
          <span>
            {formatNumber(done)} of {people(total)} done
          </span>
        </div>
        {running && left > 0 && (
          <span className="text-xs text-muted-foreground">
            Time left: {sendingTime(left + 1, campaign.delay_ms / 1000)}
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label="Emails handled"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-3 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full transition-[width] duration-700",
            running ? "airmail-stripes airmail-stripes-moving" : "bg-airmail"
          )}
          style={{ width: `${percent(done, total)}%` }}
        />
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[
          { label: "Sent", value: campaign.sent_count },
          { label: "Opened", value: campaign.opened_count, rate: true },
          { label: "Replied", value: campaign.replied_count, rate: true },
          { label: "Couldn’t send", value: campaign.failed_count },
        ].map(({ label, value, rate }) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {formatNumber(value)}
              {rate && (
                <span className="ml-1.5 text-sm font-normal text-muted-foreground">
                  {percent(value, campaign.sent_count)}%
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function PersonRow({ person, practice }: { person: CampaignRecipient; practice: boolean }) {
  const showConversation = useConversation()
  const fakeReply = useMutation({
    mutationFn: api.recipients.fakeReply,
    onSuccess: () => {
      toast.success("Practice reply added.")
      return refreshResults()
    },
  })
  const sent = person.status === "sent" || person.status === "replied"
  const name = person.name || person.email
  return (
    <TableRow>
      <TableCell className="min-w-52">
        <button
          type="button"
          onClick={() => showConversation(person.id)}
          className="rounded-sm text-left font-medium wrap-anywhere underline decoration-transparent underline-offset-4 outline-none hover:decoration-current focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {name}
        </button>
        {person.name && (
          <div className="text-xs wrap-anywhere text-muted-foreground">{person.email}</div>
        )}
      </TableCell>
      <TableCell className="min-w-40">
        <RecipientBadge status={person.status} />
        {person.status === "failed" && person.error_message && (
          <div className="mt-1 max-w-72 text-xs wrap-anywhere text-destructive">
            {person.error_message}
          </div>
        )}
        {person.sent_at && (
          <div className="mt-1 text-xs whitespace-nowrap text-muted-foreground">
            {formatDate(person.sent_at)}
          </div>
        )}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {person.open_count > 0 ? (
          <>
            {count(person.open_count, "time")}
            <div className="text-xs text-muted-foreground">
              {formatDate(person.first_opened_at)}
            </div>
          </>
        ) : (
          <span className="text-muted-foreground">{sent ? "Not yet" : ""}</span>
        )}
      </TableCell>
      <TableCell className="min-w-52">
        {person.last_reply_snippet && (
          <span className="line-clamp-2 wrap-anywhere">{person.last_reply_snippet}</span>
        )}
        {person.replied_at && (
          <span className="text-xs text-muted-foreground">
            {formatDate(person.replied_at)}
          </span>
        )}
      </TableCell>
      <TableCell>
        <div className="flex justify-end gap-2">
          {practice && sent && (
            <Button
              variant="ghost"
              size="xs"
              disabled={fakeReply.isPending}
              onClick={() => fakeReply.mutate(person.id)}
            >
              Try a fake reply
            </Button>
          )}
          <Button
            variant="outline"
            size="xs"
            aria-label={`Open emails with ${name}`}
            onClick={() => showConversation(person.id)}
          >
            Open
          </Button>
        </div>
      </TableCell>
    </TableRow>
  )
}

function People({
  recipients,
  practice,
}: {
  recipients: CampaignRecipient[]
  practice: boolean
}) {
  const [filter, setFilter] = useState("all")
  const [search, setSearch] = useState("")
  const term = search.trim().toLowerCase()
  const { matches } = FILTERS.find(({ id }) => id === filter)!
  const shown = recipients.filter(
    (person) =>
      matches(person) && `${person.name} ${person.email}`.toLowerCase().includes(term)
  )
  const { visible, more } = useShowMore(shown, `${filter} ${term}`)

  return (
    <section aria-label="People">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
          <AnimatedBackground value={filter} className="rounded-full bg-airmail-wash">
            {FILTERS.map(({ id, label, matches: fits }) => (
              <button
                key={id}
                data-id={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={cn(
                  "h-9 rounded-full px-3.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
                  filter === id && "text-airmail hover:text-airmail"
                )}
              >
                {label} <span className="tabular-nums">{recipients.filter(fits).length}</span>
              </button>
            ))}
          </AnimatedBackground>
        </div>
        <SearchInput
          label="Search people"
          value={search}
          onChange={setSearch}
          className="sm:w-60"
        />
      </div>
      <div className="overflow-hidden rounded-xl border">
        {shown.length ? (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Person</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Opened</TableHead>
                <TableHead>Reply</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((person) => (
                <PersonRow key={person.id} person={person} practice={practice} />
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="px-5 py-10 text-center text-muted-foreground">Nobody to show here.</p>
        )}
        {more}
      </div>
    </section>
  )
}

export function CampaignDetailView({ id }: { id: number }) {
  const { data, error, refetch } = useCampaign(id)
  const { checking, check } = useCheckReplies()
  const confirm = useConfirm()
  const pause = useMutation({
    mutationFn: () => api.campaigns.pause(id),
    onSuccess: () => {
      toast.info("Paused. The email being sent right now may still go out.")
      return refreshResults()
    },
  })
  const start = useMutation({
    mutationFn: () => api.campaigns.start(id),
    onSuccess: () => {
      toast.success("Sending has started.")
      return refreshResults()
    },
  })

  const back = (
    <Button
      variant="link"
      className="absolute top-3 left-4 sm:left-8 lg:top-4"
      onClick={() => navigate({ view: "campaigns" })}
    >
      <ArrowLeftIcon />
      All campaigns
    </Button>
  )

  if (!data) {
    return (
      <div className="relative pt-6">
        {back}
        <Page title="Results">
          {error ? (
            <QueryError error={error} onRetry={() => void refetch()} />
          ) : (
            <Skeleton className="h-72 rounded-xl" />
          )}
        </Page>
      </div>
    )
  }

  const { campaign, recipients } = data
  const practice = campaign.provider_mode === "demo"
  const waiting = recipients.filter(({ status }) => status === "queued").length
  const fresh = campaign.status === "draft"
  const extras = [
    campaign.cc && `CC ${campaign.cc}`,
    campaign.bcc && `BCC ${campaign.bcc}`,
    campaign.reply_to && `Replies go to ${campaign.reply_to}`,
    campaign.attachments?.length && count(campaign.attachments.length, "attached file"),
  ].filter(Boolean)

  const askToStart = async () => {
    const sure = await confirm({
      title: fresh ? `Send to ${people(waiting)}?` : `Send the remaining ${count(waiting, "email")}?`,
      body: practice
        ? "This is practice mode, so no real emails are sent."
        : `Real emails go out from ${campaign.sender_email || campaign.sender_label || "your account"} and can’t be taken back.`,
      confirm: fresh ? "Yes, send now" : "Resume sending",
    })
    if (sure) start.mutate()
  }

  return (
    <div className="relative pt-6">
      {back}
      <Page
        title={campaign.name}
        description={
          <>
            <p>
              “{campaign.template_name || "Deleted template"}” from{" "}
              {campaign.sender_email || campaign.sender_label || "practice mode"}
            </p>
            {extras.length > 0 && <p className="text-xs wrap-anywhere">{extras.join("; ")}</p>}
          </>
        }
        actions={
          <>
            {campaign.status === "running" && (
              <Button
                variant="outline"
                disabled={pause.isPending}
                onClick={() => pause.mutate()}
              >
                <PauseIcon />
                Pause
              </Button>
            )}
            {campaign.status !== "running" && waiting > 0 && (
              <Button disabled={start.isPending} onClick={() => void askToStart()}>
                <PlayIcon />
                {fresh ? "Start sending" : "Resume"}
              </Button>
            )}
            <Button variant="outline" onClick={check} aria-disabled={checking}>
              <RefreshCwIcon className={cn(checking && "animate-spin")} />
              {checking ? <TextShimmer>Checking…</TextShimmer> : "Check for replies"}
            </Button>
            <Button variant="outline" asChild>
              <a href={api.campaigns.reportUrl(id)}>
                <DownloadIcon />
                Download report
              </a>
            </Button>
          </>
        }
      >
        <Progress campaign={campaign} />
        <People recipients={recipients} practice={practice} />
      </Page>
    </div>
  )
}
