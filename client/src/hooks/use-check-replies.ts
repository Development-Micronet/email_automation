import { useIsMutating, useMutation } from "@tanstack/react-query"
import { toast } from "sonner"

import { api } from "@/lib/api"
import { count } from "@/lib/format"
import { refreshResults } from "@/lib/query-client"

const KEY = ["check-replies"]

/** One check at a time, wherever it was started. Every button shows the same busy state. */
export function useCheckReplies() {
  const checking = useIsMutating({ mutationKey: KEY }) > 0
  const { mutate } = useMutation({
    mutationKey: KEY,
    mutationFn: api.replies.sync,
    onSuccess: (result) => {
      if (result.mode === "demo") {
        toast.info("Practice mode has no real inbox to check.", {
          description: "Open something you sent and choose “Try a fake reply” to see how replies look.",
        })
      } else if (result.newReplies > 0) {
        toast.success(`You have ${count(result.newReplies, "new reply", "new replies")}.`)
      } else {
        toast.info("No new replies right now.")
      }
      for (const warning of result.warnings ?? []) {
        toast.warning("One account couldn’t be checked.", { description: warning })
      }
      return refreshResults()
    },
  })
  return { checking, check: () => !checking && mutate() }
}
