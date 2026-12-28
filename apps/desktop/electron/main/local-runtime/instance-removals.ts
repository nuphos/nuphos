import { readInstances, writeInstances } from './agent-instances.ts'
import { userDir } from './controller-types.ts'

import type { AgentInstanceRecord } from './agent-instances.ts'

/**
 * Agents no longer running here whose stored data is still being deleted. The list file keeps
 * them until that succeeds, so a failed or interrupted removal can be done again.
 */
export class Removals {
  private readonly pending = new Map<
    string,
    { userId: string; record: AgentInstanceRecord; done: Promise<void> }
  >()

  of(userId: string): AgentInstanceRecord[] {
    return [...this.pending.values()].filter((p) => p.userId === userId).map((p) => p.record)
  }

  has(instanceId: string): boolean {
    return this.pending.has(instanceId)
  }

  /** `metadata`, unless its id is still being removed: it cannot be added again yet. */
  refusing<T extends { instanceId: string }>(metadata: T): T {
    if (this.has(metadata.instanceId)) throw new Error('This runtime is being removed')

    return metadata
  }

  /** The removal of `instanceId` in progress, if one is. */
  async wait(instanceId: string): Promise<void> {
    await this.pending.get(instanceId)?.done
  }

  /** Drops `record` from the account's list file only once `erase` has succeeded. */
  run(
    dataDir: string,
    userId: string,
    record: AgentInstanceRecord,
    erase: () => Promise<void>,
    failed: () => void,
  ): Promise<void> {
    const { instanceId } = record
    const done = Promise.resolve()
      .then(erase)
      .then(
        () => {
          const dir = userDir(dataDir, userId)

          this.pending.delete(instanceId)
          // Read back rather than rewritten from memory: another account may be loaded by now.
          writeInstances(
            dir,
            readInstances(dir).filter((kept) => kept.instanceId !== instanceId),
          )
        },
        (error: unknown) => {
          this.pending.delete(instanceId)
          failed()
          throw error
        },
      )

    this.pending.set(instanceId, { userId, record, done })

    return done
  }
}
