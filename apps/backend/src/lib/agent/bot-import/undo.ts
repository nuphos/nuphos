// What one apply of an import item has made so far, so that a failed apply can take it back.
// A retry then starts from nothing, under the same preallocated ids.
import { forgetMode } from '@/lib/agent/auto-mode/store'
import { agentConversations } from '@/lib/agent/db'
import { logError } from '@/lib/observability'

import type { ImportBatch } from './batch'

type Step = () => Promise<unknown>

export class ImportUndo {
  private steps: Step[] = []

  /** Registered before the work it takes back, so work that fails halfway is covered too. */
  add(step: Step) {
    this.steps.push(step)
  }

  /** Runs `work`; when it fails, takes back everything registered, newest first, and rethrows. */
  static async around<T>(sessionId: string, work: (undo: ImportUndo) => Promise<T>): Promise<T> {
    const undo = new ImportUndo()

    try {
      return await work(undo)
    } catch (error) {
      for (const step of undo.steps.toReversed())
        // One step that fails must not keep the others from running.
        await step().catch((err: unknown) => {
          logError('agent.bot_import.undo_failed', err, { session_id: sessionId })
        })
      throw error
    }
  }
}

/** Removes a conversation this import has just made. */
export async function removeImportedConversation(batch: ImportBatch, sessionId: string) {
  await agentConversations().deleteOne({
    sessionId,
    userId: batch.userId,
    teamId: batch.teamId,
  })
  await forgetMode(sessionId, batch.userId)
}
