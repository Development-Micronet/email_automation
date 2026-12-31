// From Magic UI (magicui.design). A light that runs round the edge of whatever is busy.
import { motion, type MotionStyle } from "motion/react"

export function BorderBeam({ size = 120, duration = 5 }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 rounded-[inherit] border-2 border-transparent mask-[linear-gradient(transparent,transparent),linear-gradient(#000,#000)] mask-intersect [mask-clip:padding-box,border-box] motion-reduce:hidden"
    >
      <motion.div
        className="absolute aspect-square bg-linear-to-l from-stamp via-airmail to-transparent"
        style={
          {
            width: size,
            offsetPath: `rect(0 auto auto 0 round ${size}px)`,
          } as MotionStyle
        }
        initial={{ offsetDistance: "0%" }}
        animate={{ offsetDistance: "100%" }}
        transition={{ repeat: Infinity, ease: "linear", duration }}
      />
    </div>
  )
}
