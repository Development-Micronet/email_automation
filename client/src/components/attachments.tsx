import { useId, useRef, useState } from "react"
import { useAutoAnimate } from "@formkit/auto-animate/react"
import { useMutation } from "@tanstack/react-query"
import {
  FileArchiveIcon,
  FileIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FileVideoIcon,
  PaperclipIcon,
  XIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { FieldDescription } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { api } from "@/lib/api"
import { formatBytes } from "@/lib/format"
import type { Attachment } from "@/lib/types"
import { cn } from "@/lib/utils"

export function fileName(file: Attachment) {
  return file.originalName || file.filename
}

function FileThumb({ file }: { file: Attachment }) {
  const name = fileName(file).toLowerCase()
  if (
    file.mimeType?.startsWith("image/") ||
    /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/.test(name)
  ) {
    const src = file.previewUrl || `/api/uploads/${encodeURIComponent(file.filename)}`
    return <img src={src} alt="" className="size-8 rounded-md object-cover" />
  }
  const Icon = /\.(xlsx?|csv|ods)$/.test(name)
    ? FileSpreadsheetIcon
    : /\.(pdf|docx?|rtf|txt|odt)$/.test(name)
      ? FileTextIcon
      : /\.(zip|rar|7z|tar|gz)$/.test(name)
        ? FileArchiveIcon
        : /\.(mp4|mov|webm|avi)$/.test(name)
          ? FileVideoIcon
          : FileIcon
  return (
    <span className="grid size-8 place-items-center rounded-md bg-airmail-wash text-airmail">
      <Icon className="size-4" />
    </span>
  )
}

export function Attachments({
  files,
  onAdd,
  onRemove,
  hint,
}: {
  files: Attachment[]
  onAdd: (files: Attachment[]) => void
  onRemove: (index: number) => void
  hint: string
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [list] = useAutoAnimate<HTMLUListElement>({ duration: 180 })
  const upload = useMutation({ mutationFn: api.uploadFiles, onSuccess: onAdd })

  const add = (chosen: FileList | null) => {
    if (chosen?.length) upload.mutate([...chosen])
  }

  return (
    <div role="group" aria-labelledby={`${id}-label`} className="flex flex-col gap-2">
      <span id={`${id}-label`} className="font-medium">
        Files to attach
      </span>
      <div
        onDragOver={(event) => {
          event.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault()
          setOver(false)
          add(event.dataTransfer.files)
        }}
        className={cn(
          "flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-input p-3 transition-colors",
          over && "border-airmail bg-airmail-wash"
        )}
      >
        <Button
          variant="outline"
          size="sm"
          disabled={upload.isPending}
          onClick={() => input.current?.click()}
          type="button"
        >
          {upload.isPending ? <Spinner /> : <PaperclipIcon />}
          {upload.isPending ? "Uploading…" : "Choose files"}
        </Button>
        <span className="text-xs text-muted-foreground">
          or drop them here, up to 25 MB each
        </span>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label="Choose files"
          onChange={(event) => {
            add(event.target.files)
            event.target.value = ""
          }}
        />
      </div>
      <ul ref={list} className="flex flex-wrap gap-2 empty:hidden">
        {files.map((file, index) => (
          <li
            key={file.id ?? file.filename}
            className="flex max-w-full items-center gap-2.5 rounded-lg border p-1.5 pr-1"
          >
            <FileThumb file={file} />
            <span className="min-w-0">
              <span className="block max-w-56 truncate text-xs font-medium">
                {fileName(file)}
              </span>
              <span className="block text-xs text-muted-foreground">
                {formatBytes(file.size)}
              </span>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${fileName(file)}`}
              onClick={() => onRemove(index)}
            >
              <XIcon />
            </Button>
          </li>
        ))}
      </ul>
      <FieldDescription>{hint}</FieldDescription>
    </div>
  )
}
