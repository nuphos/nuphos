import { bindingStatus } from './runtime-pairing-client'
import { runtimes } from './runtime-registry'
import { storedAuthKey } from './runtime-registry-credentials'

type Fetch = typeof fetch

/** Tells a revoked binding apart from an unreachable runtime, which the ACP handshake cannot. */
export async function pairedBindingRevoked(
  teamId: string,
  runtimeId: string,
  fetchImpl?: Fetch,
): Promise<boolean> {
  const doc = await runtimes().findOne({ _id: runtimeId, teamId })
  const key = doc?.pairing ? storedAuthKey(doc.controlKeyEnvelope) : null

  if (!doc || !key) return false

  return (await bindingStatus(doc.url, key, fetchImpl)) === 'revoked'
}
