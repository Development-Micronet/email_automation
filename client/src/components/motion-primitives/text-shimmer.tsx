// From Motion Primitives (motion-primitives.com), in this app's colours.
import { motion, useReducedMotion } from "motion/react"

export function TextShimmer({ children }: { children: string }) {
  if (useReducedMotion()) return <span>{children}</span>
  return (
    <motion.span
      className="relative inline-block bg-[length:250%_100%,auto] bg-clip-text [background-repeat:no-repeat,padding-box] text-transparent"
      initial={{ backgroundPosition: "100% center" }}
      animate={{ backgroundPosition: "0% center" }}
      transition={{ repeat: Infinity, duration: 1.6, ease: "linear" }}
      style={{
        backgroundImage:
          "linear-gradient(90deg, #0000 calc(50% - 24px), var(--foreground), #0000 calc(50% + 24px)), linear-gradient(var(--muted-foreground), var(--muted-foreground))",
      }}
    >
      {children}
    </motion.span>
  )
}
