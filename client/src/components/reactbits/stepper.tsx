// Based on the React Bits Stepper (reactbits.dev): the step track with its sliding tile and
// the sideways page change. Its own footer is left out because each step here checks itself first.
import { useEffect, useLayoutEffect, useRef } from "react"
import { CheckIcon } from "lucide-react"

import { cn } from "@/lib/utils"

const SPRING =
  "linear(0, 0.0603, 0.2033, 0.3821, 0.5633, 0.7258, 0.8584, 0.9574, 1.0242, 1.0634, 1.0809, 1.0828, 1.0747, 1.0613, 1.046, 1.0313, 1.0186, 1.0085, 1.0012, 0.9965, 0.994, 0.9931, 0.9933, 0.9941, 0.9953, 0.9966, 0.9978, 0.9988, 1)"

const wantsLessMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches

export function Stepper({
  step,
  steps,
  onStepClick,
  children,
}: {
  step: number
  steps: string[]
  onStepClick: (step: number) => void
  children: React.ReactNode
}) {
  const track = useRef<HTMLOListElement>(null)
  const tile = useRef<HTMLSpanElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const shown = useRef(step)

  useLayoutEffect(() => {
    const place = (animate: boolean) => {
      const segment = track.current?.querySelector<HTMLElement>("[aria-current=step]")
      if (!segment || !tile.current) return
      tile.current.style.transition = animate
        ? `transform 520ms ${SPRING}, width 520ms ${SPRING}`
        : "none"
      tile.current.style.transform = `translateX(${segment.offsetLeft}px)`
      tile.current.style.width = `${segment.offsetWidth}px`
    }
    place(shown.current !== step && !wantsLessMotion())
    // The first callback comes straight away and would cut the slide short.
    let first = true
    const watch = new ResizeObserver(() => {
      if (first) first = false
      else place(false)
    })
    if (track.current) watch.observe(track.current)
    return () => watch.disconnect()
  }, [step])

  useEffect(() => {
    const from = shown.current
    shown.current = step
    if (from === step || wantsLessMotion()) return
    pane.current?.animate(
      [
        { opacity: 0, transform: `translateX(${step > from ? 28 : -28}px)` },
        { opacity: 1, transform: "none" },
      ],
      { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    )
  }, [step])

  return (
    <div className="overflow-x-clip">
      <ol
        ref={track}
        aria-label="Steps to send emails"
        className="relative flex gap-1 rounded-xl bg-muted p-1"
      >
        <span
          ref={tile}
          aria-hidden
          className="absolute inset-y-1 left-0 rounded-lg bg-background shadow-paper ring-1 ring-foreground/10"
        />
        {steps.map((title, index) => {
          const number = index + 1
          const done = number < step
          const current = number === step
          return (
            <li key={title} className="flex min-w-0 flex-1">
              <button
                type="button"
                aria-current={current ? "step" : undefined}
                aria-label={`Step ${number}: ${title}${done ? " (done)" : ""}`}
                onClick={() => onStepClick(number)}
                className="relative flex h-11 min-w-0 flex-1 items-center justify-center gap-2.5 rounded-lg px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <span
                  className={cn(
                    "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums ring-1 ring-input ring-inset",
                    current && "ring-2 ring-foreground",
                    done && "bg-foreground text-background ring-0"
                  )}
                >
                  {done ? <CheckIcon className="size-3.5" strokeWidth={3} /> : number}
                </span>
                <span
                  className={cn(
                    "truncate font-medium text-muted-foreground max-sm:hidden",
                    (current || done) && "text-foreground",
                    current && "font-semibold"
                  )}
                >
                  {title}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
      <p className="mt-3 text-sm font-semibold sm:hidden">
        Step {step} of {steps.length}: {steps[step - 1]}
      </p>
      <div ref={pane} className="-mx-1 px-1 pt-6">
        {children}
      </div>
    </div>
  )
}
