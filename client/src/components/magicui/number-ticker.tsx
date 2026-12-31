// From Magic UI (magicui.design). Screen readers get the real number, not the count-up.
import { useEffect, useRef } from "react"
import { useReducedMotion, useSpring } from "motion/react"

import { formatNumber } from "@/lib/format"

export function NumberTicker({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const still = useReducedMotion()
  const spring = useSpring(0, { damping: 60, stiffness: 180 })

  useEffect(() => {
    const show = (latest: number) => {
      if (ref.current) ref.current.textContent = formatNumber(Math.round(latest))
    }
    if (still) {
      show(value)
      return
    }
    const stop = spring.on("change", show)
    spring.set(value)
    return stop
  }, [spring, still, value])

  return (
    <>
      <span ref={ref} aria-hidden className="tabular-nums">
        0
      </span>
      <span className="sr-only">{formatNumber(value)}</span>
    </>
  )
}
