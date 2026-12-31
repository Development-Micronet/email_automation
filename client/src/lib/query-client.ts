import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { ApiError, errorMessage, SessionEndedError } from "@/lib/api"
import type { SessionStatus } from "@/lib/types"

export const keys = {
  session: ["session"],
  dashboard: ["dashboard"],
  opens: ["opens"],
  templates: ["templates"],
  contacts: ["contacts"],
  campaigns: ["campaigns"],
  campaign: (id: number) => ["campaigns", id],
  replies: ["replies"],
  thread: (recipientId: number) => ["thread", recipientId],
  settings: ["settings"],
  accounts: ["accounts"],
  team: ["team"],
} as const

export interface SessionState extends SessionStatus {
  /** Why the sign-in page is showing, when it isn't obvious. */
  notice?: string
}

function sessionEnded() {
  queryClient.setQueryData<SessionState>(keys.session, (session) =>
    session?.user
      ? {
          setupRequired: false,
          user: null,
          notice: "Your session ended. Please sign in again.",
        }
      : session
  )
}

export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      if (error instanceof SessionEndedError) sessionEnded()
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _result, mutation) => {
      if (error instanceof SessionEndedError) return sessionEnded()
      if (mutation.meta?.inlineError) return
      toast.error(errorMessage(error))
    },
  }),
  defaultOptions: {
    queries: {
      retry: (failures, error) =>
        failures < 2 && !(error instanceof ApiError && error.status >= 400),
    },
  },
})

/** Refreshes everything that sending, replying or deleting can change. */
export function refreshResults() {
  return Promise.all(
    [keys.dashboard, keys.opens, keys.campaigns, keys.replies].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey })
    )
  )
}

export function refreshAccounts() {
  return Promise.all(
    [keys.accounts, keys.settings, keys.dashboard].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey })
    )
  )
}
