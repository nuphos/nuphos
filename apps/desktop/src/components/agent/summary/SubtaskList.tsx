import { FoldedList } from './FoldedList'
import { ThreadRow } from './ChatSummaryRows'

import type { SubAgent } from './chatSummaryModel'

/** Rows shown before the list is expanded, about the old 20rem cap; the panel scrolls the rest. */
export const SUBTASK_PREVIEW_COUNT = 10

/** Filters stay outside the list. Expansion belongs to the list, not the section fold. */
export function SubtaskList({
  subAgents,
  onOpen,
}: {
  subAgents: SubAgent[]
  onOpen: (id: string) => void
}) {
  return (
    <FoldedList
      items={subAgents}
      previewCount={SUBTASK_PREVIEW_COUNT}
      renderRow={({ conversation, state }) => (
        <ThreadRow
          key={conversation.sessionId}
          conversation={conversation}
          state={state}
          onOpen={onOpen}
        />
      )}
    />
  )
}
