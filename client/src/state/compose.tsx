import { createContext, useContext, useMemo } from "react"

import { useDraft } from "@/hooks/use-draft"
import { readPeople, withoutPerson, writePeople, type ReadPeople } from "@/lib/people"
import type { Attachment, Person, Template } from "@/lib/types"

export interface ComposeDraft {
  step: number
  accountId: number | null
  templateId: number | null
  name: string
  addedFiles: Attachment[]
  /** Files that come with the template but were taken off this send. */
  removedFiles: string[]
  peopleText: string
  /** Extra columns by email, for {{placeholders}} the text box doesn't show. */
  details: Record<string, Record<string, string>>
  delay: string
  startNow: boolean
  cc: string
  bcc: string
  replyTo: string
  previewEmail: string | null
}

const EMPTY: ComposeDraft = {
  step: 1,
  accountId: null,
  templateId: null,
  name: "",
  addedFiles: [],
  removedFiles: [],
  peopleText: "",
  details: {},
  delay: "10",
  startNow: true,
  cc: "",
  bcc: "",
  replyTo: "",
  previewEmail: null,
}

function detailsOf(people: Person[]) {
  return Object.fromEntries(people.map((person) => [person.email, person.variables]))
}

interface ComposeActions {
  update: (patch: Partial<ComposeDraft>) => void
  chooseTemplate: (templateId: number) => void
  /** Adds people who aren't in the list yet and returns how many were new. */
  addPeople: (people: Person[]) => number
  removePerson: (email: string) => void
  /** Starts at the first step with exactly these people. */
  startWithPeople: (people: Person[], name: string) => void
  startWithText: (peopleText: string) => void
  startWithTemplate: (templateId: number) => void
  reset: () => void
}

interface Compose extends ReadPeople, ComposeActions {
  draft: ComposeDraft
}

const ComposeContext = createContext<Compose | null>(null)

export function ComposeProvider({ children }: { children: React.ReactNode }) {
  const { draft, set, peek } = useDraft(EMPTY)

  const actions = useMemo<ComposeActions>(() => {
    const update = (patch: Partial<ComposeDraft>) => set({ ...peek(), ...patch })
    return {
      update,
      chooseTemplate: (templateId) => update({ templateId, removedFiles: [] }),
      addPeople: (people) => {
        const { peopleText, details } = peek()
        const known = new Set(readPeople(peopleText).people.map(({ email }) => email))
        const added = people.filter(({ email }) => !known.has(email) && known.add(email))
        update({
          peopleText: [peopleText.trimEnd(), writePeople(added)].filter(Boolean).join("\n"),
          details: { ...details, ...detailsOf(people) },
        })
        return added.length
      },
      removePerson: (email) =>
        update({ peopleText: withoutPerson(peek().peopleText, email) }),
      startWithPeople: (people, name) =>
        update({
          step: 1,
          peopleText: writePeople(people),
          details: detailsOf(people),
          name: peek().name.trim() ? peek().name : name,
        }),
      startWithText: (peopleText) => update({ step: 1, peopleText, details: {} }),
      startWithTemplate: (templateId) =>
        update({ step: 1, templateId, removedFiles: [] }),
      reset: () => set(EMPTY),
    }
  }, [peek, set])

  const list = useMemo(
    () => readPeople(draft.peopleText, draft.details),
    [draft.peopleText, draft.details]
  )
  const value = useMemo(() => ({ draft, ...list, ...actions }), [draft, list, actions])

  return <ComposeContext value={value}>{children}</ComposeContext>
}

export function useCompose() {
  const compose = useContext(ComposeContext)
  if (!compose) throw new Error("useCompose needs a ComposeProvider")
  return compose
}

/** The template's own files, minus any taken off, plus files added for this send. */
export function filesToSend(draft: ComposeDraft, template: Template | undefined) {
  const fromTemplate = (template?.attachments ?? []).filter(
    (file) => !draft.removedFiles.includes(file.filename)
  )
  return [...fromTemplate, ...draft.addedFiles]
}
