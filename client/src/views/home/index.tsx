import { useState } from "react"
import {
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  EyeOffIcon,
  MailOpenIcon,
  MailXIcon,
  ReplyIcon,
  SendIcon,
} from "lucide-react"

import { CampaignTable } from "@/components/campaign-table"
import { NumberTicker } from "@/components/magicui/number-ticker"
import { Page } from "@/components/page"
import { QueryError } from "@/components/query-error"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { useDashboard } from "@/hooks/use-data"
import { count, formatNumber, people as peopleCount } from "@/lib/format"
import { readPeople } from "@/lib/people"
import { navigate, type SettingsTab, type View } from "@/lib/router"
import type { Dashboard, Kpis } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useCompose } from "@/state/compose"
import { Activity } from "@/views/home/activity"
import { DailyChart } from "@/views/home/daily-chart"

function Stat({
  label,
  value,
  rate,
  detail,
  view,
}: {
  label: string
  value: number
  rate?: number
  detail: string
  view: View
}) {
  return (
    <button
      type="button"
      onClick={() => navigate({ view })}
      className="rounded-xl border bg-card px-5 py-4 text-left transition-colors outline-none hover:border-input hover:bg-well focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="block font-medium">{label}</span>
      <span className="mt-1 flex items-center gap-2.5 text-[2rem] leading-tight font-semibold">
        <NumberTicker value={value} />
        {rate !== undefined && (
          <span className="rounded-full bg-airmail-wash px-2 py-0.5 text-xs text-airmail">
            {rate}%
          </span>
        )}
      </span>
      <span className="mt-0.5 block text-xs text-muted-foreground">{detail}</span>
    </button>
  )
}

function Stats({ kpis, tracking }: { kpis: Kpis; tracking: boolean }) {
  const sent = kpis.totalSent > 0
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
      <Stat
        label="Sent"
        value={kpis.totalSent}
        detail={`In ${count(kpis.totalCampaigns, "campaign")}`}
        view="campaigns"
      />
      <Stat
        label="Opened"
        value={kpis.totalOpened}
        rate={tracking && sent ? kpis.openRate : undefined}
        detail={tracking ? "People who opened" : "Tracking is off"}
        view="campaigns"
      />
      <Stat
        label="Replied"
        value={kpis.totalReplied}
        rate={sent ? kpis.replyRate : undefined}
        detail={count(kpis.unreadReplies, "new reply", "new replies")}
        view="replies"
      />
      <Stat label="Contacts" value={kpis.totalContacts} detail="Saved people" view="contacts" />
    </div>
  )
}

function GettingStarted({ data }: { data: Dashboard }) {
  const { kpis } = data
  const steps: { done: boolean; title: string; text: string; view: View; action: string }[] = [
    {
      done: data.accountCount > 0,
      title: "Connect your email account",
      text: "So emails are sent from your own address.",
      view: "settings",
      action: "Connect",
    },
    {
      done: kpis.totalTemplates > 0,
      title: "Choose or write an email",
      text: "There are three examples you can edit.",
      view: "templates",
      action: "Open templates",
    },
    {
      done: kpis.totalContacts > 0 || kpis.totalRecipients > 0,
      title: "Add the people you want to email",
      text: "Type them in or upload a CSV file.",
      view: "contacts",
      action: "Add people",
    },
    {
      done: kpis.totalCampaigns > 0,
      title: "Send your first emails",
      text: "You’ll see a preview and confirm before anything is sent.",
      view: "compose",
      action: "Start",
    },
  ]
  const next = steps.findIndex((step) => !step.done)
  if (next === -1) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Getting started</CardTitle>
        <CardDescription>Four steps to your first emails</CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="grid gap-x-8 gap-y-1 xl:grid-cols-2">
          {steps.map((step, index) => (
            <li key={step.title} className="flex items-center gap-3.5 py-2.5">
              <span
                className={cn(
                  "grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold ring-1 ring-input",
                  step.done && "bg-success-wash text-success ring-transparent",
                  index === next && "bg-primary text-primary-foreground ring-transparent"
                )}
              >
                {step.done ? <CheckIcon className="size-4" aria-label="Done" /> : index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{step.title}</span>
                <span className="block text-xs text-muted-foreground">{step.text}</span>
              </span>
              {!step.done && (
                <Button
                  size="sm"
                  variant={index === next ? "default" : "outline"}
                  onClick={() => navigate({ view: step.view })}
                >
                  {step.action}
                </Button>
              )}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  )
}

interface Notice {
  Icon: typeof ReplyIcon
  tone: string
  text: string
  action?: string
  to?: { view: View; tab?: SettingsTab }
}

function noticesFor(kpis: Kpis, tracking: boolean): Notice[] {
  const silent = Math.max(0, kpis.totalOpened - kpis.totalReplied)
  const notices: (Notice | false)[] = [
    kpis.unreadReplies > 0 && {
      Icon: ReplyIcon,
      tone: "bg-success-wash text-success",
      text: `You have ${count(kpis.unreadReplies, "new reply", "new replies")} to read.`,
      action: "Read replies",
      to: { view: "replies" },
    },
    kpis.totalFailed > 0 && {
      Icon: MailXIcon,
      tone: "bg-destructive-wash text-destructive",
      text: `${count(kpis.totalFailed, "email")} couldn’t be sent.`,
      action: "See results",
      to: { view: "campaigns" },
    },
    !tracking &&
      kpis.totalSent > 0 && {
        Icon: EyeOffIcon,
        tone: "bg-warning-wash text-warning",
        text: "You can’t see who opens your emails yet.",
        action: "Set up open tracking",
        to: { view: "settings", tab: "tracking" },
      },
    tracking &&
      silent > 0 && {
        Icon: MailOpenIcon,
        tone: "bg-warning-wash text-warning",
        text: `${peopleCount(silent)} opened your email but ${silent === 1 ? "hasn’t" : "haven’t"} replied. A good time to follow up.`,
        action: "See who",
        to: { view: "campaigns" },
      },
    kpis.totalQueued > 0 && {
      Icon: ClockIcon,
      tone: "bg-airmail-wash text-airmail",
      text: `${count(kpis.totalQueued, "email is", "emails are")} waiting to be sent.`,
      action: "See progress",
      to: { view: "campaigns" },
    },
  ]
  const active = notices.filter((notice) => notice !== false)
  if (active.length) return active
  return [
    kpis.totalSent > 0
      ? {
          Icon: CircleCheckIcon,
          tone: "bg-success-wash text-success",
          text: "You’re all caught up.",
        }
      : {
          Icon: SendIcon,
          tone: "bg-airmail-wash text-airmail",
          text: "Nothing sent yet. Your results appear here after your first emails.",
        },
  ]
}

function Attention({ kpis, tracking }: { kpis: Kpis; tracking: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Needs your attention</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))]">
          {noticesFor(kpis, tracking).map(({ Icon, tone, text, action, to }) => (
            <li key={text} className="flex flex-col gap-3 rounded-lg bg-well p-4">
              <span className={cn("grid size-9 place-items-center rounded-lg", tone)}>
                <Icon className="size-[1.125rem]" />
              </span>
              <p>{text}</p>
              {action && to && (
                <Button
                  variant="link"
                  className="mt-auto self-start"
                  onClick={() => navigate(to)}
                >
                  {action}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function QuickSend() {
  const compose = useCompose()
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  return (
    <Card>
      <CardHeader>
        <CardTitle>Quick send</CardTitle>
        <CardDescription>Add people here, then choose the email</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            const { people } = readPeople(text)
            if (!people.length) {
              setError("Add at least one email address.")
              return
            }
            // Joins anyone already waiting in “Send emails” instead of replacing them.
            compose.addPeople(people)
            compose.update({ step: 1 })
            navigate({ view: "compose" })
          }}
        >
          <Field data-invalid={!!error}>
            <FieldLabel htmlFor="quick-people" className="sr-only">
              People to email
            </FieldLabel>
            <Textarea
              id="quick-people"
              className="min-h-26"
              placeholder="alice@example.com, Alice, Acme Inc"
              aria-invalid={!!error}
              value={text}
              onChange={(event) => {
                setText(event.target.value)
                setError("")
              }}
            />
            {error ? (
              <FieldError>{error}</FieldError>
            ) : (
              <FieldDescription>One person per line: email, name, company</FieldDescription>
            )}
          </Field>
          <Button type="submit">Continue</Button>
        </form>
      </CardContent>
    </Card>
  )
}

function Results({ kpis, tracking }: { kpis: Kpis; tracking: boolean }) {
  const sent = kpis.totalSent
  const replied = Math.min(kpis.totalReplied, sent)
  const opened = tracking ? Math.max(0, Math.min(kpis.totalOpened, sent) - replied) : 0
  const rows = [
    { label: "Replied", value: replied, colour: "bg-result-replied" },
    ...(tracking
      ? [{ label: "Opened, no reply yet", value: opened, colour: "bg-result-opened" }]
      : []),
    {
      label: tracking ? "Not opened yet" : "No reply yet",
      value: sent - replied - opened,
      colour: "bg-result-waiting",
    },
    { label: "Couldn’t send", value: kpis.totalFailed, colour: "bg-result-failed" },
  ]
  const total = sent + kpis.totalFailed
  return (
    <Card>
      <CardHeader>
        <CardTitle>How your emails did</CardTitle>
        <CardDescription>Everything sent so far</CardDescription>
      </CardHeader>
      <CardContent>
        <div aria-hidden className="flex h-3 gap-0.5 overflow-hidden rounded-full">
          {total ? (
            rows
              .filter((row) => row.value > 0)
              .map((row) => (
                <span
                  key={row.label}
                  className={cn("min-w-1 transition-[flex-grow] duration-500", row.colour)}
                  style={{ flexGrow: row.value, flexBasis: 0 }}
                />
              ))
          ) : (
            <span className="flex-1 bg-muted" />
          )}
        </div>
        <dl className="mt-4 flex flex-col gap-2.5">
          {rows.map((row) => (
            <div key={row.label} className="flex items-center gap-2.5">
              <span aria-hidden className={cn("size-2.5 rounded-full", row.colour)} />
              <dt>{row.label}</dt>
              <dd className="ml-auto font-semibold tabular-nums">{formatNumber(row.value)}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}

export function HomeView() {
  const { data, error, refetch } = useDashboard({ live: true })
  const tracking = data?.openTracking.enabled ?? false

  return (
    <Page title="Home" description="See who opened and replied to your emails.">
      {data ? (
        <div className="flex flex-col gap-4 sm:gap-5">
          <Stats kpis={data.kpis} tracking={tracking} />
          <GettingStarted data={data} />
          <div className="grid items-start gap-4 sm:gap-5 xl:grid-cols-[minmax(0,1fr)_21rem]">
            <div className="flex min-w-0 flex-col gap-4 sm:gap-5">
              <Attention kpis={data.kpis} tracking={tracking} />
              <Activity replies={data.recentReplies} />
            </div>
            <div className="flex min-w-0 flex-col gap-4 sm:gap-5">
              <QuickSend />
              <Results kpis={data.kpis} tracking={tracking} />
            </div>
          </div>
          <DailyChart days={data.timeline} />
          {data.campaigns.length > 0 && (
            <Card className="pb-0">
              <CardHeader>
                <CardTitle>Your campaigns</CardTitle>
                <CardAction>
                  <Button variant="link" onClick={() => navigate({ view: "campaigns" })}>
                    See all
                  </Button>
                </CardAction>
              </CardHeader>
              <CampaignTable campaigns={data.campaigns} />
            </Card>
          )}
        </div>
      ) : error ? (
        <QueryError error={error} onRetry={() => void refetch()} />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            {[1, 2, 3, 4].map((card) => (
              <Skeleton key={card} className="h-31 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-72 rounded-xl" />
        </div>
      )}
    </Page>
  )
}
