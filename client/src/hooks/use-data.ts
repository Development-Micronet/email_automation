import { keepPreviousData, useQuery } from "@tanstack/react-query"

import { api } from "@/lib/api"
import { keys } from "@/lib/query-client"

const LIVE = 2500

/** Live on the home page. Elsewhere it only keeps the unread badge and status fresh. */
export function useDashboard({ live = false } = {}) {
  return useQuery({
    queryKey: keys.dashboard,
    queryFn: api.dashboard,
    refetchInterval: live ? LIVE : 20_000,
  })
}

export function useRecentOpens() {
  return useQuery({
    queryKey: keys.opens,
    queryFn: api.recentOpens,
    refetchInterval: LIVE,
  })
}

export function useTemplates() {
  return useQuery({ queryKey: keys.templates, queryFn: api.templates.list })
}

export function useContacts({ enabled = true } = {}) {
  return useQuery({ queryKey: keys.contacts, queryFn: api.contacts.list, enabled })
}

export function useAccounts() {
  return useQuery({ queryKey: keys.accounts, queryFn: api.accounts.list })
}

export function useSettings() {
  return useQuery({ queryKey: keys.settings, queryFn: api.settings.get })
}

export function useCampaigns() {
  return useQuery({
    queryKey: keys.campaigns,
    queryFn: api.campaigns.list,
    refetchInterval: ({ state }) =>
      state.data?.some((campaign) => campaign.status === "running") ? LIVE : false,
  })
}

export function useCampaign(id: number) {
  return useQuery({
    queryKey: keys.campaign(id),
    queryFn: () => api.campaigns.detail(id),
    refetchInterval: ({ state }) =>
      state.data?.campaign.status === "running" ? LIVE : false,
  })
}

export function useReplies(search: string) {
  return useQuery({
    queryKey: [...keys.replies, search],
    queryFn: () => api.replies.list(search),
    placeholderData: keepPreviousData,
  })
}

export function useTeam({ enabled }: { enabled: boolean }) {
  return useQuery({ queryKey: keys.team, queryFn: api.team.list, enabled })
}

/** The email as one person will receive it. Keeps the last one on screen while the next loads. */
export function useRenderedEmail(
  input: {
    subject: string
    body_html: string
    variables: Record<string, string>
  } | null
) {
  return useQuery({
    queryKey: ["rendered-email", input],
    queryFn: () => api.templates.preview(input!),
    enabled: input !== null,
    placeholderData: keepPreviousData,
    gcTime: 60_000,
  })
}
