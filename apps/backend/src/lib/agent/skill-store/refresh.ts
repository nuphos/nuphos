import { getScopeSyncRevision, SYNC_WAIT_MS, syncScope } from './sync'

/**
 * `syncScope` for a request that must answer soon: when an earlier sync is cached, it goes on
 * with that after SYNC_WAIT_MS and leaves the sync running. A scope never synced is waited for,
 * since its cache holds only some of the skills.
 */
export async function refreshScope(scope: string): Promise<void> {
  const synced = syncScope(scope)

  await Promise.race([synced, Bun.sleep(SYNC_WAIT_MS)])
  if ((await getScopeSyncRevision(scope)) === null) await synced
}
