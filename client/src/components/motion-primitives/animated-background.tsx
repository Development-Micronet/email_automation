// From Motion Primitives (motion-primitives.com), changed so the page decides which item is on.
import { Children, cloneElement, useId, type ReactElement } from "react"
import { motion, type Transition } from "motion/react"

import { cn } from "@/lib/utils"

type Item = ReactElement<{
  "data-id": string
  className?: string
  children?: React.ReactNode
}>

export function AnimatedBackground({
  value,
  children,
  className,
  transition = { type: "spring", bounce: 0.15, duration: 0.4 },
}: {
  value: string
  children: Item | Item[]
  className?: string
  transition?: Transition
}) {
  const id = useId()
  return Children.map(children, (child) =>
    cloneElement(
      child,
      { className: cn("relative isolate", child.props.className) },
      child.props["data-id"] === value && (
        <motion.span
          aria-hidden
          layoutId={`background-${id}`}
          // Only slide sideways or down the list, not when the page around it scrolls.
          layoutDependency={value}
          className={cn("absolute inset-0 -z-10", className)}
          transition={transition}
        />
      ),
      child.props.children
    )
  )
}
