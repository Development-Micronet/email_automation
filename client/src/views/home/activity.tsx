import { useMemo, useState } from "react"
import { useAutoAnimate } from "@formkit/auto-animate/react"

import { useConversation } from "@/components/conversation"
import { SearchInput } from "@/components/search-input"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { useRecentOpens } from "@/hooks/use-data"
import { count, initial, isBounce, timeAgo } from "@/lib/format"
import type { RecentOpen, Reply } from "@/lib/types"
import { cn } from "@/lib/utils"

interface Event {
  key: string
  recipientId: number
  name: string
  label: string
  detail: string
  campaign: string
  colour: string
  at: string
}

function toEvents(replies: Reply[], opens: RecentOpen[]): Event[] {
  return [
    ...replies.map((reply) => {
      const bounce = isBounce(reply)
      return {
        key: `reply-${reply.id}`,
        recipientId: reply.recipient_id,
        name:
          (!bounce && reply.from_name) || reply.recipient_name || reply.from_email,
        label: bounce ? "Not delivered" : reply.is_read ? "Replied" : "New reply",
        detail: reply.snippet || reply.subject,
        campaign: reply.campaign_name ?? "",
        colour: bounce ? "bg-result-failed" : "bg-result-replied",
        at: reply.received_at,
      }
    }),
    ...opens.map((open) => ({
      key: `open-${open.recipient_id}`,
      recipientId: open.recipient_id,
      name: open.name || open.email,
      label: `Opened ${count(open.open_count, "time")}`,
      detail: open.campaign_name,
      campaign: open.campaign_name,
      colour: "bg-result-opened",
      at: open.last_opened_at,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at))
}

export function Activity({ replies }: { replies: Reply[] }) {
  const { data: opens } = useRecentOpens()
  const showConversation = useConversation()
  const [search, setSearch] = useState("")
  const [list] = useAutoAnimate<HTMLUListElement>({ duration: 200 })
  const events = useMemo(() => toEvents(replies, opens ?? []), [replies, opens])
  const term = search.trim().toLowerCase()
  const shown = events.filter((event) =>
    `${event.name} ${event.label} ${event.detail} ${event.campaign}`
      .toLowerCase()
      .includes(term)
  )

  return (
    <Card className="gap-3 pb-0">
      <CardHeader className="gap-y-3 sm:grid-cols-[1fr_auto]">
        <div>
          <CardTitle>Recent activity</CardTitle>
          <CardDescription>Latest replies and opens</CardDescription>
        </div>
        {events.length > 0 && (
          <SearchInput
            label="Search activity"
            value={search}
            onChange={setSearch}
            className="sm:w-56"
          />
        )}
      </CardHeader>
      <CardContent className="px-0">
        {shown.length ? (
          <ul ref={list} className="max-h-96 overflow-y-auto border-t">
            {shown.map((event) => (
              <li key={event.key} className="border-b last:border-b-0">
                <button
                  type="button"
                  onClick={() => showConversation(event.recipientId)}
                  className="flex w-full items-center gap-3.5 px-5 py-3 text-left outline-none hover:bg-well focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                >
                  <span
                    aria-hidden
                    className="relative grid size-9 shrink-0 place-items-center rounded-full bg-muted font-semibold"
                  >
                    {initial(event.name)}
                    <span
                      className={cn(
                        "absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-background",
                        event.colour
                      )}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex justify-between gap-3">
                      <span className="truncate font-medium">{event.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {timeAgo(event.at)}
                      </span>
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{event.label}:</span>{" "}
                      {event.detail}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-t px-5 py-10 text-center text-muted-foreground">
            {events.length
              ? "Nothing matches your search."
              : "Replies and opens show up here after you send emails."}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
