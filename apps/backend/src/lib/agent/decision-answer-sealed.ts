import { AppError } from '@/lib/errors'
import { plaintextRefused } from '@/lib/team-encryption'

import type { InputRequest } from './db/pending-decision'
import type { DecisionAnswer } from './decision-channel-reply'

/** What the person wrote themselves: typed text, and any choice the card did not offer. */
export function ownWords(request: InputRequest, answer: DecisionAnswer): (string | undefined)[] {
  const asked = [
    { said: answer, options: request.options },
    ...(answer.questions ?? []).map((said, i) => ({
      said,
      options: request.questions?.[i]?.options,
    })),
  ]

  return asked.flatMap(({ said, options }) => [
    said.text,
    ...(said.choices ?? []).filter((choice) => !options?.includes(choice)),
  ])
}

/**
 * The server stores an answer and a dismiss reason as it receives them, so an end-to-end
 * encrypted team (nuphos/nuphos#7147) takes only the card's own options, or sealed text.
 */
export async function assertSealedWords(teamId: string, ...words: (string | undefined)[]) {
  if (await plaintextRefused(teamId, ...words))
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'This team is end-to-end encrypted: choose one of the options, without a note or reason',
    )
}
