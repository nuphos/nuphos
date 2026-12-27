import { readInstances, writeInstances } from './agent-instances.ts'
import { userDir } from './controller-types.ts'

import type { AgentInstanceRecord } from './agent-instances.ts'

/**
 * Agents no longer running here whose stored data is still being deleted. The list file keeps
 * them until that succeeds, so a failed or interrupted removal can be done again.
 */
export class Removals {
  private readonly pending = new Map<string, { userId: string; record: AgentInstanceRecord }>()

  of(userId: string): AgentInstanceRecord[] {
    return [...this.pending.values()].filter((p) => p.userId === userId).map((p) => p.record)
  }

  /** Drops `record` from the account's list file only once `erase` has succeeded. */
  async run(
    dataDir: string,
    userId: string,
    record: AgentInstanceRecord,
    erase: () => Promise<void>,
  ): Promise<void> {
    const { instanceId } = record

    const dir = userDir(dataDir, userId)

    this.pending.set(instanceId, { userId, record })
    try {
      await erase()
    } finally {
      this.pending.delete(instanceId)
    }
    // Read back rather than rewritten from memory: another account may be loaded by now.
    writeInstances(
      dir,
      readInstances(dir).filter((kept) => kept.instanceId !== instanceId),
    )
  }
}
