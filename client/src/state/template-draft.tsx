import { createContext, useContext, useMemo } from "react"

import { useDraft } from "@/hooks/use-draft"
import type { TemplateInput } from "@/lib/api"
import type { Template } from "@/lib/types"

const NEW_TEMPLATE: TemplateInput = {
  name: "",
  category: "Outreach",
  subject: "",
  body_html: "<p>Hi {{name}},</p><p><br/></p><p>Best regards,<br/>{{sender_name}}</p>",
  attachments: [],
}

export interface TemplateDraft {
  /** null while writing a new template. */
  id: number | null
  fields: TemplateInput
  saved: TemplateInput
  /** Changes when another template is opened, so the editor knows to load its text. */
  revision: number
}

interface TemplateDraftActions {
  open: (template: Template | null) => void
  update: (patch: Partial<TemplateInput>) => void
  markSaved: (id: number, saved: TemplateInput) => void
  close: () => void
  peek: () => TemplateDraft | null
}

interface TemplateDraftState extends TemplateDraftActions {
  draft: TemplateDraft | null
  changed: boolean
}

const TemplateDraftContext = createContext<TemplateDraftState | null>(null)

function toFields(template: Template): TemplateInput {
  const { name, category, subject, body_html, attachments } = template
  return { name, category, subject, body_html, attachments }
}

export function TemplateDraftProvider({ children }: { children: React.ReactNode }) {
  const { draft, set, peek } = useDraft<TemplateDraft | null>(null)

  const actions = useMemo<TemplateDraftActions>(
    () => ({
      peek,
      open: (template) => {
        const fields = template ? toFields(template) : NEW_TEMPLATE
        const revision = (peek()?.revision ?? 0) + 1
        set({ id: template?.id ?? null, fields, saved: fields, revision })
      },
      update: (patch) => {
        const current = peek()
        if (current) set({ ...current, fields: { ...current.fields, ...patch } })
      },
      markSaved: (id, saved) => {
        const current = peek()
        if (current) set({ ...current, id, saved })
      },
      close: () => set(null),
    }),
    [peek, set]
  )

  const value = useMemo(
    () => ({
      ...actions,
      draft,
      changed: !!draft && JSON.stringify(draft.fields) !== JSON.stringify(draft.saved),
    }),
    [draft, actions]
  )

  return <TemplateDraftContext value={value}>{children}</TemplateDraftContext>
}

export function useTemplateDraft() {
  const context = useContext(TemplateDraftContext)
  if (!context) throw new Error("useTemplateDraft needs a TemplateDraftProvider")
  return context
}
