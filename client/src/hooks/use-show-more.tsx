import { useState } from "react"

import { Button } from "@/components/ui/button"
import { formatNumber } from "@/lib/format"

const PAGE = 100

/** Long tables show 100 rows at a time. A new filter or search starts again from the top. */
export function useShowMore<T>(rows: T[], filter: string) {
  const [state, setState] = useState({ filter, limit: PAGE })
  const limit = state.filter === filter ? state.limit : PAGE
  return {
    visible: rows.slice(0, limit),
    more: rows.length > limit && (
      <div className="flex items-center justify-center gap-4 border-t p-4 text-xs text-muted-foreground">
        Showing {formatNumber(limit)} of {formatNumber(rows.length)}
        <Button
          variant="outline"
          size="sm"
          onClick={() => setState({ filter, limit: limit + PAGE })}
        >
          Show more
        </Button>
      </div>
    ),
  }
}
