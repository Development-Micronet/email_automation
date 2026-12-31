import { SearchIcon } from "lucide-react"

import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"

export function SearchInput({
  label,
  value,
  onChange,
  className,
  autoFocus,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  className?: string
  autoFocus?: boolean
}) {
  return (
    <InputGroup className={className}>
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)}
      />
    </InputGroup>
  )
}
