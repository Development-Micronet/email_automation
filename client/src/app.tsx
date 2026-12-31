import { useEffect, useState } from "react"
import { QueryClientProvider, useQuery } from "@tanstack/react-query"
import { MotionConfig } from "motion/react"

import { AppShell } from "@/components/app-shell"
import { ConfirmProvider } from "@/components/confirm"
import { ConversationProvider } from "@/components/conversation"
import { QueryError } from "@/components/query-error"
import { SendOffProvider } from "@/components/send-off"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { api } from "@/lib/api"
import { keys, queryClient, type SessionState } from "@/lib/query-client"
import type { User } from "@/lib/types"
import { ComposeProvider, useCompose } from "@/state/compose"
import { SessionContext } from "@/state/session"
import { TemplateDraftProvider, useTemplateDraft } from "@/state/template-draft"
import { SignIn } from "@/views/sign-in"

/** Asks before the tab closes on something that was typed but not saved or sent. */
function useLeaveWarning() {
  const { draft } = useCompose()
  const { changed } = useTemplateDraft()
  const unsaved = changed || draft.peopleText.trim() !== ""
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [unsaved])
}

function Session() {
  const { data, error, refetch } = useQuery<SessionState>({
    queryKey: keys.session,
    queryFn: api.session.status,
    staleTime: Infinity,
  })
  const compose = useCompose()
  const templateDraft = useTemplateDraft()
  const [lastUser, setLastUser] = useState<number | null>(null)
  useLeaveWarning()

  const forget = () => {
    queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== "session" })
    compose.reset()
    templateDraft.close()
  }

  // Unfinished work waits for the same person to sign back in, and only for them.
  const signedIn = (user: User) => {
    if (lastUser !== null && lastUser !== user.id) forget()
    setLastUser(user.id)
    queryClient.setQueryData<SessionState>(keys.session, { setupRequired: false, user })
  }

  if (error && !data) {
    return (
      <main className="grid min-h-svh place-items-center p-6">
        <QueryError error={error} onRetry={() => void refetch()} />
      </main>
    )
  }
  if (!data) return null
  if (!data.user) {
    return (
      <SignIn setup={data.setupRequired} notice={data.notice} onSignedIn={signedIn} />
    )
  }

  const signOut = async () => {
    await api.session.logout().catch(() => undefined)
    forget()
    queryClient.setQueryData<SessionState>(keys.session, {
      setupRequired: false,
      user: null,
    })
  }

  return (
    <SessionContext value={{ user: data.user, signOut }}>
      <ConversationProvider>
        <SendOffProvider>
          <AppShell />
        </SendOffProvider>
      </ConversationProvider>
    </SessionContext>
  )
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <TooltipProvider>
          <ComposeProvider>
            <TemplateDraftProvider>
              <ConfirmProvider>
                <Session />
              </ConfirmProvider>
            </TemplateDraftProvider>
          </ComposeProvider>
        </TooltipProvider>
        <Toaster position="bottom-right" closeButton />
      </MotionConfig>
    </QueryClientProvider>
  )
}
