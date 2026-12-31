import { cn } from "@/lib/utils"

export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5 font-display text-2xl", className)}>
      <svg viewBox="0 0 28 20" className="w-7" aria-hidden>
        <rect width="28" height="20" rx="2.5" className="fill-airmail" />
        <path
          d="m2 3 12 9L26 3"
          fill="none"
          stroke="#fff"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      MailPulse
    </span>
  )
}
