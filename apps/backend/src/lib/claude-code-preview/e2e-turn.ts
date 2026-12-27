import { getConversationBySessionId } from '@/lib/agent/db'
import { encryptedTurn, teamCapabilities } from '@/lib/team-encryption'

import type { EncryptedTurn } from '@/lib/team-encryption'

/**
 * How an end-to-end encrypted team's turn names its place (nuphos/nuphos#7150), and a Task's
 * turn its parent too, where the computer seals what it reports (#7259). A plaintext team's
 * turn names none.
 */
export async function e2eTurn(target: EncryptedTurn) {
  const turn = await encryptedTurn(target)

  if (!turn) return undefined
  const parentId = (await getConversationBySessionId(turn.conversationId))?.parentSessionId

  return parentId ? { ...turn, parentId } : turn
}

/**
 * For a handler that cannot await: `sealed` is false until the lookup says the
 * team is end-to-end encrypted, while `allowPlaintextTerminal` fails closed
 * (false until plaintext turns are confirmed, and false on lookup error) so
 * live terminal stdout never leaks for an encrypted team.
 */
export function watchTurnEncryption(teamId: string): {
  sealed: () => boolean
  allowPlaintextTerminal: () => boolean
} {
  let sealed = false
  let plaintextConfirmed = false

  void teamCapabilities(teamId).then(
    ({ plaintextTurns }) => {
      sealed = !plaintextTurns
      plaintextConfirmed = plaintextTurns
    },
    () => {},
  )

  return {
    sealed: () => sealed,
    allowPlaintextTerminal: () => plaintextConfirmed,
  }
}

/**
 * For a handler that cannot await: whether the team is end-to-end encrypted, false until the
 * lookup says so and when it fails.
 */
export function watchSealed(teamId: string): () => boolean {
  return watchTurnEncryption(teamId).sealed
}
