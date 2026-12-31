import { useState } from "react"
import { InboxIcon, RefreshCwIcon } from "lucide-react"

import { useConversation } from "@/components/conversation"
import { TextShimmer } from "@/components/motion-primitives/text-shimmer"
import { Page } from "@/components/page"
import { QueryError } from "@/components/query-error"
import { SearchInput } from "@/components/search-input"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { useCheckReplies } from "@/hooks/use-check-replies"
import { useReplies } from "@/hooks/use-data"
import { useDebounced } from "@/hooks/use-debounced"
import { formatDate, initial, isBounce } from "@/lib/format"
import type { Reply } from "@/lib/types"
import { cn } from "@/lib/utils"

function ReplyRow({ reply }: { reply: Reply }) {
  const showConversation = useConversation()
  const bounce = isBounce(reply)
  const unread = !bounce && !reply.is_read
  const name = reply.from_name || reply.from_email
  return (
    <li>
      <button
        type="button"
        onClick={() => showConversation(reply.recipient_id)}
        className="flex w-full gap-4 px-5 py-4 text-left outline-none hover:bg-well focus-visible:bg-well focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <span
          aria-hidden
          className={cn(
            "grid size-10 shrink-0 place-items-center rounded-full bg-muted font-semibold",
            unread && "bg-success-wash text-success",
            bounce && "bg-destructive-wash text-destructive"
          )}
        >
          {initial(name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={cn("wrap-anywhere", unread && "font-semibold")}>{name}</span>
            {unread && <Badge variant="success">New</Badge>}
            {bounce && <Badge variant="danger">Not delivered</Badge>}
            <span className="ml-auto text-xs text-muted-foreground">
              {formatDate(reply.received_at)}
            </span>
          </span>
          <span className="block text-xs wrap-anywhere text-muted-foreground">
            {reply.from_name && `${reply.from_email}, `}from “{reply.campaign_name}”
          </span>
          <span className={cn("mt-1 line-clamp-2 wrap-anywhere", unread && "font-medium")}>
            {reply.snippet || reply.subject}
          </span>
        </span>
      </button>
    </li>
  )
}

export function RepliesView() {
  const [search, setSearch] = useState("")
  const term = useDebounced(search.trim())
  const { data, error, refetch } = useReplies(term)
  const { checking, check } = useCheckReplies()

  return (
    <Page
      title="Replies"
      description="Everyone who wrote back. Click a reply to read the whole conversation."
      actions={
        <Button variant="outline" onClick={check} aria-disabled={checking}>
          <RefreshCwIcon className={cn(checking && "animate-spin")} />
          {checking ? <TextShimmer>Checking…</TextShimmer> : "Check for new replies"}
        </Button>
      }
    >
      <SearchInput
        label="Search replies"
        value={search}
        onChange={setSearch}
        className="mb-4 max-w-sm"
      />
      <div className="overflow-hidden rounded-xl border">
        {data ? (
          data.length ? (
            <ul className="divide-y">
              {data.map((reply) => (
                <ReplyRow key={reply.id} reply={reply} />
              ))}
            </ul>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <InboxIcon />
                </EmptyMedia>
                <EmptyTitle>{term ? "Nothing matches your search" : "No replies yet"}</EmptyTitle>
                <EmptyDescription>
                  {term
                    ? "Try a name, an email address or a word from the message."
                    : "When someone writes back, their message appears here."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )
        ) : error ? (
          <QueryError error={error} onRetry={() => void refetch()} />
        ) : (
          <div className="flex flex-col gap-4 p-5">
            {[1, 2, 3].map((row) => (
              <Skeleton key={row} className="h-14" />
            ))}
          </div>
        )}
      </div>
    </Page>
  )
}
