import { createContext, useCallback, useContext, useRef, useState } from "react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

interface Question {
  title: string
  body: React.ReactNode
  /** Says exactly what will happen, like "Delete template". */
  confirm: string
  cancel?: string
  danger?: boolean
}

type Ask = (question: Question) => Promise<boolean>

const ConfirmContext = createContext<Ask | null>(null)

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [question, setQuestion] = useState<Question | null>(null)
  const [open, setOpen] = useState(false)
  const answer = useRef<(yes: boolean) => void>(undefined)

  const ask = useCallback<Ask>((next) => {
    answer.current?.(false)
    setQuestion(next)
    setOpen(true)
    return new Promise((resolve) => {
      answer.current = resolve
    })
  }, [])

  const reply = (yes: boolean) => {
    setOpen(false)
    answer.current?.(yes)
    answer.current = undefined
  }

  return (
    <ConfirmContext value={ask}>
      {children}
      <AlertDialog open={open} onOpenChange={(next) => !next && reply(false)}>
        {question && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{question.title}</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="w-full">{question.body}</div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{question.cancel ?? "Cancel"}</AlertDialogCancel>
              <AlertDialogAction
                variant={question.danger ? "danger" : "default"}
                onClick={() => reply(true)}
              >
                {question.confirm}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </ConfirmContext>
  )
}

export function useConfirm() {
  const ask = useContext(ConfirmContext)
  if (!ask) throw new Error("useConfirm needs a ConfirmProvider")
  return ask
}
