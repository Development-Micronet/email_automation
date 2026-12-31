import { useCallback, useRef, useState } from "react"

/**
 * State for something being written. `peek` reads the newest value from a
 * callback, so a slow upload can't overwrite what was typed while it ran.
 */
export function useDraft<T>(initial: T) {
  const [draft, setState] = useState(initial)
  const latest = useRef(initial)
  const set = useCallback((next: T) => {
    latest.current = next
    setState(next)
  }, [])
  const peek = useCallback(() => latest.current, [])
  return { draft, set, peek }
}
