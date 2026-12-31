import { useEffect, useRef, useState } from "react"

import { cn } from "@/lib/utils"

const SHELL = `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank"><style>
html{overflow:hidden}
body{margin:0;padding:1px 0;font:15px/1.55 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1b2334;overflow-wrap:anywhere;overflow-x:auto}
img{max-width:100%;height:auto}pre{white-space:pre-wrap;font-family:inherit;margin:0}
</style></head><body></body></html>`

/**
 * Shows an email with its own styles, away from the app's. Scripts can't run in it:
 * replies come from strangers.
 */
export function EmailFrame({
  html,
  title,
  className,
}: {
  html: string
  title: string
  className?: string
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const [height, setHeight] = useState(96)

  useEffect(() => {
    const body = ready ? frame.current?.contentDocument?.body : null
    if (!body) return
    body.innerHTML = html
    const observer = new ResizeObserver(() => setHeight(Math.ceil(body.scrollHeight) + 2))
    observer.observe(body)
    return () => observer.disconnect()
  }, [html, ready])

  return (
    <iframe
      ref={frame}
      title={title}
      srcDoc={SHELL}
      sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin"
      referrerPolicy="no-referrer"
      onLoad={() => setReady(true)}
      style={{ height }}
      className={cn("block w-full border-0", className)}
    />
  )
}

export function textAsHtml(text: string) {
  const pre = document.createElement("pre")
  pre.textContent = text
  return pre.outerHTML
}
