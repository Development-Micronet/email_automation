import { useEffect, useRef, useState } from "react"
import {
  BarChart3Icon,
  FileTextIcon,
  HomeIcon,
  MenuIcon,
  RefreshCwIcon,
  ReplyIcon,
  SendIcon,
  SlidersHorizontalIcon,
  UserRoundIcon,
} from "lucide-react"
import { motion } from "motion/react"
import { toast } from "sonner"

import { Brand } from "@/components/brand"
import { useConfirm } from "@/components/confirm"
import { AnimatedBackground } from "@/components/motion-primitives/animated-background"
import { TextShimmer } from "@/components/motion-primitives/text-shimmer"
import { SmoothScroll } from "@/components/smooth-scroll"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { useCheckReplies } from "@/hooks/use-check-replies"
import { useDashboard } from "@/hooks/use-data"
import { formatDate, initial } from "@/lib/format"
import { navigate, useRoute, type View } from "@/lib/router"
import { cn } from "@/lib/utils"
import { useCompose } from "@/state/compose"
import { useSession } from "@/state/session"
import { useTemplateDraft } from "@/state/template-draft"
import { CampaignsView } from "@/views/campaigns"
import { ComposeView } from "@/views/compose"
import { ContactsView } from "@/views/contacts"
import { HomeView } from "@/views/home"
import { RepliesView } from "@/views/replies"
import { SettingsView } from "@/views/settings"
import { TemplatesView } from "@/views/templates"

const NAV: { view: View; label: string; Icon: typeof HomeIcon }[] = [
  { view: "dashboard", label: "Home", Icon: HomeIcon },
  { view: "compose", label: "Send emails", Icon: SendIcon },
  { view: "campaigns", label: "Sent & results", Icon: BarChart3Icon },
  { view: "replies", label: "Replies", Icon: ReplyIcon },
  { view: "templates", label: "Email templates", Icon: FileTextIcon },
  { view: "contacts", label: "Contacts", Icon: UserRoundIcon },
  { view: "settings", label: "Settings", Icon: SlidersHorizontalIcon },
]

const VIEW: Record<View, React.ComponentType> = {
  dashboard: HomeView,
  compose: ComposeView,
  campaigns: CampaignsView,
  replies: RepliesView,
  templates: TemplatesView,
  contacts: ContactsView,
  settings: SettingsView,
}

function Connection() {
  const { data } = useDashboard()
  const { checking, check } = useCheckReplies()
  const practice = data?.providerMode === "demo"
  const checkedAt = formatDate(data?.lastReplySyncAt)
  return (
    <div className="rounded-xl border bg-background p-3.5">
      {data && (
        <p className="flex gap-2.5 text-xs">
          <span
            className={cn(
              "mt-1.5 size-2 shrink-0 rounded-full",
              practice ? "bg-result-opened" : "bg-result-replied"
            )}
          />
          <span className="min-w-0 wrap-anywhere">
            {practice
              ? "Practice mode (no real emails)"
              : data.gmailUser
                ? `Sending as ${data.gmailUser}`
                : "Email account not connected"}
          </span>
        </p>
      )}
      <p className="mt-2 mb-2.5 text-xs text-muted-foreground">
        {checkedAt ? `Replies checked ${checkedAt}` : "Replies not checked yet"}
      </p>
      <Button
        variant="outline"
        size="xs"
        className="w-full"
        onClick={check}
        aria-disabled={checking}
      >
        <RefreshCwIcon className={cn(checking && "animate-spin")} />
        {checking ? <TextShimmer>Checking…</TextShimmer> : "Check for new replies"}
      </Button>
    </div>
  )
}

function Rail({ onNavigate }: { onNavigate?: () => void }) {
  const { view } = useRoute()
  const { data } = useDashboard()
  const { user, signOut } = useSession()
  const compose = useCompose()
  const { changed } = useTemplateDraft()
  const confirm = useConfirm()
  const unread = data?.kpis.unreadReplies ?? 0

  const leave = async () => {
    if (changed || compose.draft.peopleText.trim()) {
      const sure = await confirm({
        title: "Sign out and lose your unfinished work?",
        body: changed
          ? "Your changes to an email template haven’t been saved."
          : "The people you added in “Send emails” haven’t been emailed or saved.",
        confirm: "Sign out",
        danger: true,
      })
      if (!sure) return
    }
    signOut()
  }

  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto bg-rail px-4 pt-7 pb-5">
      <Brand className="px-2.5" />
      <nav aria-label="Main" className="flex flex-col gap-1">
        <AnimatedBackground
          value={view}
          className="rounded-lg bg-background shadow-paper ring-1 ring-foreground/8"
        >
          {NAV.map(({ view: target, label, Icon }) => (
            <button
              key={target}
              data-id={target}
              type="button"
              aria-current={view === target ? "page" : undefined}
              onClick={() => {
                navigate({ view: target })
                onNavigate?.()
              }}
              className={cn(
                "flex h-11 w-full items-center gap-3 rounded-lg px-3 text-left font-medium text-foreground/80 transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
                view === target && "font-semibold text-airmail hover:text-airmail"
              )}
            >
              <Icon className="size-[1.125rem] shrink-0" />
              {label}
              {target === "replies" && unread > 0 && (
                <span className="ml-auto grid h-6 min-w-6 place-items-center rounded-full bg-airmail px-1.5 text-xs font-semibold text-white">
                  {unread}
                  <span className="sr-only"> new</span>
                </span>
              )}
            </button>
          ))}
        </AnimatedBackground>
      </nav>
      <div className="mt-auto flex flex-col gap-4">
        <Connection />
        <div className="flex items-center gap-3 px-1">
          <span
            aria-hidden
            className="grid size-9 shrink-0 place-items-center rounded-full bg-primary font-semibold text-primary-foreground"
          >
            {initial(user.name || user.email)}
          </span>
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate font-medium">{user.name || user.email}</span>
            <span className="text-xs text-muted-foreground">
              {user.role === "admin" ? "Administrator" : "Team member"}
            </span>
          </span>
          <Button variant="link" className="text-xs" onClick={() => void leave()}>
            Sign out
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Google and Microsoft send people back here with the outcome in the address. */
function useConnectionResult() {
  const done = useRef(false)
  useEffect(() => {
    if (done.current) return
    done.current = true
    const params = new URLSearchParams(window.location.search)
    const result = params.get("oauth")
    const error = params.get("oauth_error")
    if (!result && !error) return
    if (error) toast.error("The account couldn’t be connected.", { description: error })
    else if (result === "microsoft_connected") toast.success("Outlook is connected.")
    else toast.success("Gmail is connected.")
    navigate({ view: "settings" }, { replace: true })
  }, [])
}

export function AppShell() {
  const { view, campaign } = useRoute()
  const [menuOpen, setMenuOpen] = useState(false)
  const page = `${view}-${campaign ?? ""}`
  const Current = VIEW[view]
  useConnectionResult()

  return (
    <div className="min-h-svh lg:pl-62">
      <a
        href="#content"
        className="fixed top-2 left-2 z-60 -translate-y-20 rounded-lg bg-primary px-4 py-2 text-primary-foreground focus:translate-y-0"
      >
        Skip to the page
      </a>
      <SmoothScroll page={page} />
      <aside className="fixed inset-y-0 left-0 hidden w-62 border-r lg:block">
        <Rail />
      </aside>
      <div className="sticky top-0 z-30 flex h-15 items-center justify-between border-b bg-rail px-4 lg:hidden">
        <Brand className="text-xl" />
        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <SheetTrigger asChild>
            <Button variant="outline">
              <MenuIcon />
              Menu
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 gap-0">
            <SheetTitle className="sr-only">Menu</SheetTitle>
            <SheetDescription className="sr-only">
              Pages, connection status and sign out
            </SheetDescription>
            <Rail onNavigate={() => setMenuOpen(false)} />
          </SheetContent>
        </Sheet>
      </div>
      <main id="content" tabIndex={-1} className="outline-none">
        <motion.div
          key={page}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.18 }}
        >
          <Current />
        </motion.div>
      </main>
    </div>
  )
}
