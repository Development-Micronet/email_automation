import { useEffect, useRef } from "react"

/** Every page starts the same way: its name, one line about it, and its own actions. */
export function Page({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    document.title = `${title} | MailPulse`
  }, [title])

  return (
    <div className="mx-auto w-full max-w-[1240px] px-4 pt-7 pb-16 sm:px-8 lg:pt-10">
      <header className="mb-7 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1
            ref={heading}
            tabIndex={-1}
            className="font-display text-[2rem] leading-tight wrap-break-word outline-none sm:text-[2.5rem]"
          >
            {title}
          </h1>
          {description && (
            <div className="mt-1.5 max-w-[65ch] text-muted-foreground">{description}</div>
          )}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  )
}
