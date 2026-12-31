import { useSyncExternalStore } from "react"

export const VIEWS = [
  "dashboard",
  "compose",
  "campaigns",
  "replies",
  "templates",
  "contacts",
  "settings",
] as const
export type View = (typeof VIEWS)[number]

export const SETTINGS_TABS = ["accounts", "tracking", "team", "advanced"] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]

export interface Route {
  view: View
  /** The campaign being looked at, on the campaigns page. */
  campaign: number | null
  tab: SettingsTab
}

const LAST_VIEW = "mailpulse_view"

function lastView() {
  try {
    return localStorage.getItem(LAST_VIEW)
  } catch {
    return null
  }
}

function readRoute(): Route {
  const params = new URLSearchParams(window.location.search)
  const view = params.get("view") ?? lastView()
  const tab = params.get("tab")
  return {
    view: VIEWS.find((name) => name === view) ?? "dashboard",
    campaign: Number(params.get("campaign")) || null,
    tab: SETTINGS_TABS.find((name) => name === tab) ?? "accounts",
  }
}

function toUrl(route: Route) {
  const params = new URLSearchParams({ view: route.view })
  if (route.view === "campaigns" && route.campaign) {
    params.set("campaign", String(route.campaign))
  }
  if (route.view === "settings" && route.tab !== "accounts") params.set("tab", route.tab)
  return `${window.location.pathname}?${params}`
}

let current = readRoute()
const listeners = new Set<() => void>()

function show(route: Route) {
  current = route
  try {
    localStorage.setItem(LAST_VIEW, route.view)
  } catch {
    // Private windows can block storage. The address bar still has the page.
  }
  listeners.forEach((listener) => listener())
}

window.addEventListener("popstate", () => show(readRoute()))

export function navigate(
  to: { view: View; campaign?: number | null; tab?: SettingsTab },
  { replace = false } = {}
) {
  const route: Route = {
    view: to.view,
    campaign: to.campaign ?? null,
    tab: to.tab ?? "accounts",
  }
  const url = toUrl(route)
  const same = url === window.location.pathname + window.location.search
  if (replace || same) window.history.replaceState(null, "", url)
  else window.history.pushState(null, "", url)
  show(route)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useRoute() {
  return useSyncExternalStore(subscribe, () => current)
}
