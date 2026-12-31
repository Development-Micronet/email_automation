import type { Contact, Person } from "@/lib/types"

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/
const NAME_AND_ADDRESS = /^"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*(?:,(.*))?$/
const HEADING = /^e-?mail( address)?$/

export function isEmail(text: string) {
  return EMAIL.test(text.trim())
}

/** Splits one line into fields. Accepts "quoted, values" and rows pasted from a spreadsheet. */
function splitFields(line: string) {
  if (line.includes("\t")) return line.split("\t").map((part) => part.trim())
  const fields: string[] = []
  let field = ""
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char !== '"') field += char
      else if (line[i + 1] === '"') field += line[++i]
      else quoted = false
    } else if (char === '"' && !field.trim()) {
      quoted = true
      field = ""
    } else if (char === ",") {
      fields.push(field.trim())
      field = ""
    } else {
      field += char
    }
  }
  fields.push(field.trim())
  return fields
}

function readLine(line: string) {
  const match = NAME_AND_ADDRESS.exec(line)
  if (match) return [match[2], match[1].trim(), ...splitFields(match[3] ?? "")]
  return splitFields(line)
}

export interface ReadPeople {
  people: Person[]
  /** Lines that don't start with an email address. */
  skipped: string[]
  repeated: number
}

/**
 * Reads "email, name, company, role" lines. `details` holds extra columns by
 * email (from a CSV file or a saved contact) so {{placeholders}} can use them.
 */
export function readPeople(
  text: string,
  details: Record<string, Record<string, string>> = {}
): ReadPeople {
  const people = new Map<string, Person>()
  const skipped: string[] = []
  let repeated = 0
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  lines.forEach((line, index) => {
    const [first = "", name = "", company = "", role = ""] = readLine(line.trim())
    const email = first.toLowerCase()
    if (!isEmail(email)) {
      if (index > 0 || !HEADING.test(email)) skipped.push(line.trim())
      return
    }
    if (people.has(email)) {
      repeated++
      return
    }
    people.set(email, {
      email,
      name,
      company,
      role,
      variables: { ...details[email], email, name, company, role },
    })
  })
  return { people: [...people.values()], skipped, repeated }
}

/** Takes one person out and leaves every other line exactly as it was typed. */
export function withoutPerson(text: string, email: string) {
  return text
    .split(/\r?\n/)
    .filter((line) => readLine(line.trim())[0]?.toLowerCase() !== email)
    .join("\n")
}

export function writePerson(person: Pick<Person, "email" | "name" | "company" | "role">) {
  const fields = [person.email, person.name, person.company, person.role]
  while (fields.length > 1 && !fields.at(-1)) fields.pop()
  return fields
    .map((field) => (/[",\t]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field))
    .join(", ")
}

export function writePeople(people: Person[]) {
  return people.map(writePerson).join("\n")
}

export function contactToPerson(contact: Contact): Person {
  const extra: Record<string, string> = {}
  for (const [key, value] of Object.entries(contact.custom_fields ?? {})) {
    if (value !== null && value !== undefined) extra[key] = String(value)
  }
  const { email, name, company, role } = contact
  return { email, name, company, role, variables: { ...extra, email, name, company, role } }
}

export function matchesContact(contact: Contact, search: string) {
  const text = search.trim().toLowerCase()
  if (!text) return true
  return [contact.email, contact.name, contact.company].some((value) =>
    (value ?? "").toLowerCase().includes(text)
  )
}
