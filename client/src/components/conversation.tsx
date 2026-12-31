import { createContext, useContext, useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { MailOpenIcon, MailXIcon } from "lucide-react"

import { EmailFrame, textAsHtml } from "@/components/email-frame"
import { QueryError } from "@/components/query-error"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { api } from "@/lib/api"
import { count, formatDate, isBounce } from "@/lib/format"
import { keys, refreshResults } from "@/lib/query-client"
import type { Thread } from "@/lib/types"
import { cn } from "@/lib/utils"

const ConversationContext = createContext<((recipientId: number) => void) | null>(null)

function Message({
  title,
  date,
  subject,
  html,
  tone = "sent",
}: {
  title: string
  date: string | null
  subject: string
  html: string
  tone?: "sent" | "reply" | "bounce"
}) {
  return (
    <article className="overflow-hidden rounded-xl border">
      <header
        className={cn(
          "flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2.5",
          tone === "sent" && "bg-muted",
          tone === "reply" && "bg-success-wash text-success",
          tone === "bounce" && "bg-destructive-wash text-destructive"
        )}
      >
        <h3 className="font-semibold wrap-anywhere">{title}</h3>
        <span className="text-xs">{formatDate(date) ?? "Not sent yet"}</span>
      </header>
      <div className="p-4">
        <p className="mb-3 font-medium wrap-anywhere">{subject}</p>
        <EmailFrame html={html} title={`${title}: ${subject}`} />
      </div>
    </article>
  )
}

function Messages({ thread: { recipient, replies } }: { thread: Thread }) {
  return (
    <div className="flex flex-col gap-4">
      <Message
        title="You sent"
        date={recipient.sent_at}
        subject={recipient.rendered_subject}
        html={recipient.rendered_html || "<p>This email hasn’t been written out yet.</p>"}
      />
      {recipient.status === "failed" && (
        <p className="flex gap-2.5 text-destructive">
          <MailXIcon className="mt-0.5 size-5 shrink-0" />
          <span>{recipient.error_message || "This email couldn’t be sent."}</span>
        </p>
      )}
      {recipient.sent_at && (
        <p className="flex gap-2.5 text-muted-foreground">
          <MailOpenIcon className="mt-0.5 size-5 shrink-0" />
          {recipient.open_count > 0 ? (
            <span>
              <strong className="text-foreground">
                Opened {count(recipient.open_count, "time")}
              </strong>
              . First on {formatDate(recipient.first_opened_at)}, last on{" "}
              {formatDate(recipient.last_opened_at)}.
            </span>
          ) : (
            <span>Not opened yet, or their email app is blocking images.</span>
          )}
        </p>
      )}
      {replies.map((reply) => {
        const bounce = isBounce(reply)
        const name = reply.from_name || reply.from_email
        return (
          <Message
            key={reply.id}
            title={bounce ? "Not delivered" : `Reply from ${name}`}
            date={reply.received_at}
            subject={reply.subject}
            html={reply.body_html || textAsHtml(reply.body_text || reply.snippet)}
            tone={bounce ? "bounce" : "reply"}
          />
        )
      })}
      {!replies.length && recipient.sent_at && (
        <p className="text-muted-foreground">No reply yet.</p>
      )}
    </div>
  )
}

export function ConversationProvider({ children }: { children: React.ReactNode }) {
  const [recipientId, setRecipientId] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  const { data, error, refetch } = useQuery({
    queryKey: keys.thread(recipientId ?? 0),
    queryFn: () => api.recipients.thread(recipientId!),
    enabled: open && recipientId !== null,
  })

  // Reading a conversation marks its replies as read on the server.
  useEffect(() => {
    if (open && data) void refreshResults()
  }, [open, data])

  const [show] = useState(() => (id: number) => {
    setRecipientId(id)
    setOpen(true)
  })

  return (
    <ConversationContext value={show}>
      {children}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
          <SheetHeader className="border-b pr-14">
            <SheetTitle className="wrap-anywhere">
              {data ? data.recipient.name || data.recipient.email : "Conversation"}
            </SheetTitle>
            <SheetDescription className="wrap-anywhere">
              {data ? (
                <>
                  {data.recipient.name && `${data.recipient.email}, `}
                  from “{data.recipient.campaign_name}”
                </>
              ) : (
                "Loading the emails…"
              )}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-6">
            {error ? (
              <QueryError error={error} onRetry={() => void refetch()} />
            ) : data ? (
              <Messages thread={data} />
            ) : (
              <div className="flex flex-col gap-4">
                <Skeleton className="h-64" />
                <Skeleton className="h-6 w-2/3" />
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </ConversationContext>
  )
}

export function useConversation() {
  const show = useContext(ConversationContext)
  if (!show) throw new Error("useConversation needs a ConversationProvider")
  return show
}
