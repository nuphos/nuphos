import { isToolApproval } from '../../lib/runtimeExecution.ts'

import type { RuntimeExecution } from '../../lib/runtimeExecution.ts'

/** A tool call the Bot's turn waits on, for its owner to allow or reject. */
export type PendingToolApproval = {
  waitId: string
  toolCallId: string
  title: string
  /** What the agent said the call is for. */
  description: string
  /** What the call was given, as the Task panel's Input shows it. */
  input?: unknown
  /** When it was asked, epoch milliseconds. */
  at: number
}

/**
 * The tool approvals a Bot's turn waits on, as its runtime reports them, the
 * oldest first. Each names the tool call it holds, whose title says what it runs.
 */
export function pendingToolApprovals(
  runtimeState: RuntimeExecution | undefined,
): PendingToolApproval[] {
  const tools = runtimeState?.tools ?? []

  return (runtimeState?.requests ?? [])
    .filter(isToolApproval)
    .map((request) => {
      const tool = tools.find((candidate) => candidate.id === request.ref)
      const input = request.toolCall?.input
      const said = (input as { description?: unknown } | null | undefined)?.description

      return {
        waitId: request.waitId,
        toolCallId: request.ref!,
        title: (request.toolCall?.title ?? tool?.title)?.trim() ?? '',
        description: (tool?.description ?? (typeof said === 'string' ? said : ''))?.trim() ?? '',
        input,
        at: request.createdAt,
      }
    })
    .sort((a, b) => a.at - b.at)
}
