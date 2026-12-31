import { useEffect, useLayoutEffect, useRef } from "react"
import Lenis from "lenis"

/** Things that float above the page scroll by themselves. */
const FLOATING =
  "[role=dialog], [role=alertdialog], [role=listbox], [role=menu], [data-sonner-toaster]"

/**
 * Smooth page scrolling. A list with its own scrollbar scrolls by itself first; when it
 * reaches either end, the page carries on.
 */
export function SmoothScroll({ page }: { page: string }) {
  const lenis = useRef<Lenis>(undefined)

  useEffect(() => {
    const scroller = new Lenis({
      autoRaf: true,
      lerp: 0.14,
      allowNestedScroll: true,
      prevent: (node) => node.matches(FLOATING),
    })
    lenis.current = scroller

    // Dialogs lock the page behind them; the smooth scroller has to respect that too.
    const follow = () => {
      if (document.body.hasAttribute("data-scroll-locked")) scroller.stop()
      else scroller.start()
    }
    const observer = new MutationObserver(follow)
    observer.observe(document.body, { attributeFilter: ["data-scroll-locked"] })

    return () => {
      observer.disconnect()
      scroller.destroy()
      lenis.current = undefined
    }
  }, [])

  useLayoutEffect(() => {
    if (lenis.current) lenis.current.scrollTo(0, { immediate: true, force: true })
    else window.scrollTo(0, 0)
  }, [page])

  return null
}
