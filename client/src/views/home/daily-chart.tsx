import { useState } from "react"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { count, formatDay, formatNumber } from "@/lib/format"
import type { DayActivity } from "@/lib/types"
import { cn } from "@/lib/utils"

/** A round number at or above the tallest bar that also halves evenly. */
function axisTop(highest: number) {
  if (highest <= 4) return 4
  const size = 10 ** Math.floor(Math.log10(highest))
  return [1, 2, 4, 6, 8, 10].map((step) => step * size).find((top) => top >= highest)!
}

function Bars({ days }: { days: DayActivity[] }) {
  const [active, setActive] = useState<number | null>(null)
  const top = axisTop(Math.max(...days.map((day) => Math.max(day.sent, day.replies))))
  const day = active === null ? undefined : days[active]

  const move = (event: React.KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (!step) return
    event.preventDefault()
    const from = active ?? (step > 0 ? -1 : days.length)
    setActive(Math.min(days.length - 1, Math.max(0, from + step)))
  }

  return (
    <div className="flex gap-3">
      <div
        aria-hidden
        className="flex h-52 flex-col justify-between text-right text-xs leading-none text-muted-foreground tabular-nums"
      >
        <span className="-mt-1.5">{formatNumber(top)}</span>
        <span>{formatNumber(top / 2)}</span>
        <span className="-mb-1.5">0</span>
      </div>
      <div className="min-w-0 flex-1">
        <div
          role="group"
          tabIndex={0}
          aria-label="Emails sent and replies for each of the last 14 days. Use the left and right arrow keys to read each day."
          onKeyDown={move}
          onBlur={() => setActive(null)}
          onPointerLeave={() => setActive(null)}
          className="relative flex h-52 rounded-md border-b bg-[linear-gradient(var(--border)_1px,transparent_1px)] bg-size-[100%_50%] outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {days.map((entry, index) => (
            <div
              key={entry.date}
              onPointerEnter={() => setActive(index)}
              onPointerDown={() => setActive(index)}
              className={cn(
                "flex flex-1 items-end justify-center gap-0.5 px-0.5",
                active === index && "bg-foreground/5"
              )}
            >
              <span
                className="w-full max-w-5 rounded-t-sm bg-chart-1"
                style={{ height: `${(entry.sent / top) * 100}%` }}
              />
              <span
                className="w-full max-w-5 rounded-t-sm bg-chart-2"
                style={{ height: `${(entry.replies / top) * 100}%` }}
              />
            </div>
          ))}
          {day && active !== null && (
            <div
              className="pointer-events-none absolute bottom-full z-10 mb-2 rounded-lg border bg-popover px-3 py-2 text-xs whitespace-nowrap shadow-float"
              style={
                active < days.length / 2
                  ? { left: `${(active / days.length) * 100}%` }
                  : { right: `${((days.length - 1 - active) / days.length) * 100}%` }
              }
            >
              <div className="font-semibold">{formatDay(day.date)}</div>
              <div>{formatNumber(day.sent)} sent</div>
              <div>{count(day.replies, "reply", "replies")}</div>
            </div>
          )}
        </div>
        <p aria-live="polite" className="sr-only">
          {day &&
            `${formatDay(day.date)}: ${day.sent} sent, ${count(day.replies, "reply", "replies")}`}
        </p>
        <div aria-hidden className="mt-2 flex text-xs text-muted-foreground">
          {days.map((entry, index) => (
            <span key={entry.date} className="relative h-5 flex-1">
              {(days.length - 1 - index) % 3 === 0 && (
                <span
                  className={cn(
                    "absolute left-1/2 -translate-x-1/2 whitespace-nowrap",
                    index === days.length - 1 && "right-0 left-auto translate-x-0"
                  )}
                >
                  {formatDay(entry.date)}
                </span>
              )}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

export function DailyChart({ days }: { days: DayActivity[] }) {
  const [asTable, setAsTable] = useState(false)
  const empty = days.every((day) => !day.sent && !day.replies)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Last 14 days</CardTitle>
        <CardDescription>Emails sent and replies received each day</CardDescription>
        {!empty && (
          <CardAction>
            <Button variant="link" onClick={() => setAsTable(!asTable)}>
              {asTable ? "Show as chart" : "Show as table"}
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {empty ? (
          <p className="py-8 text-center text-muted-foreground">
            Nothing sent or received in the last 14 days.
          </p>
        ) : asTable ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Day</TableHead>
                <TableHead className="text-right">Sent</TableHead>
                <TableHead className="text-right">Replies</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.map((day) => (
                <TableRow key={day.date}>
                  <TableCell className="py-1.5">{formatDay(day.date)}</TableCell>
                  <TableCell className="py-1.5 text-right tabular-nums">
                    {formatNumber(day.sent)}
                  </TableCell>
                  <TableCell className="py-1.5 text-right tabular-nums">
                    {formatNumber(day.replies)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <>
            <div className="mb-5 flex gap-5 text-xs">
              <span className="flex items-center gap-2">
                <span className="size-2.5 rounded-full bg-chart-1" /> Sent
              </span>
              <span className="flex items-center gap-2">
                <span className="size-2.5 rounded-full bg-chart-2" /> Replies
              </span>
            </div>
            <Bars days={days} />
          </>
        )}
      </CardContent>
    </Card>
  )
}
