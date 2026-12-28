import { agentConversations } from './shared'

/** External records have no watchers: drop any an earlier release stored. Idempotent. */
export async function unwatchExternalRecords(): Promise<void> {
  await agentConversations().updateMany(
    { external: { $exists: true }, watcherIds: { $exists: true } },
    { $unset: { watcherIds: '' } },
  )
}
