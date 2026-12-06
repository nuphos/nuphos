import { isToolApproval } from '../../lib/runtimeExecution.ts'

import type { RuntimeExecution } from '../../lib/runtimeExecution.ts'

/** A tool call the Bot's turn waits on, for its owner to allow or reject. */
export type PendingToolApproval = {
  waitId: string
  toolCallId: string
  title: string
  /** What the agent said the call is for. */
  description: string
  /** The command a terminal call runs, when it differs from the title. */
  command: string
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
      const title = tool?.title?.trim() ?? ''
      const command = tool?.terminal?.command?.trim() ?? ''

      return {
        waitId: request.waitId,
        toolCallId: request.ref!,
        title,
        description: tool?.description?.trim() ?? '',
        command: command === title ? '' : command,
        at: request.createdAt,
      }
    })
    .sort((a, b) => a.at - b.at)
}
