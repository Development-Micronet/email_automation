import { cn } from "@/lib/utils"

export function Stamp({ practice, className }: { practice: boolean; className?: string }) {
  return (
    <div
      className={cn(
        "grid h-20 w-16 shrink-0 place-items-center border-2 border-dotted bg-background p-1 text-center",
        practice ? "border-input text-muted-foreground" : "border-stamp text-stamp",
        className
      )}
    >
      <div
        className={cn(
          "grid size-full place-items-center text-xs leading-tight font-semibold",
          practice ? "bg-muted" : "bg-stamp text-white"
        )}
      >
        {practice ? (
          "Practice only"
        ) : (
          <svg viewBox="0 0 32 24" className="w-8" aria-hidden>
            <path
              d="M1 1h30v22H1zM1 2l15 12L31 2"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </div>
    </div>
  )
}

/** The front of the envelope, addressed to one person. */
export function EnvelopeFront({
  from,
  fromEmail,
  to,
  practice,
}: {
  from: string
  fromEmail: string
  to: { name: string; company: string; email: string }
  practice: boolean
}) {
  return (
    <div className="airmail-edge bg-background shadow-paper">
      <div className="flex min-h-44 flex-col gap-5 p-4 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 text-xs">
            <div className="text-muted-foreground">From</div>
            <div className="font-medium wrap-anywhere">{from}</div>
            {fromEmail !== from && (
              <div className="wrap-anywhere text-muted-foreground">{fromEmail}</div>
            )}
          </div>
          <Stamp practice={practice} />
        </div>
        <div className="font-mono text-lg leading-snug wrap-anywhere sm:pl-[38%]">
          {to.name && <div>{to.name}</div>}
          {to.company && <div>{to.company}</div>}
          <div>{to.email}</div>
        </div>
      </div>
    </div>
  )
}
