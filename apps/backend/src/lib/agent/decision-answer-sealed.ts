import { AppError } from '@/lib/errors'
import { isSealedName } from '@/lib/identity/encryption'
import { plaintextRefused } from '@/lib/team-encryption'

import { isServerOption } from './tools-skilled/server-options'

import type { InputRequest } from './db/pending-decision'
import type { DecisionAnswer } from './decision-channel-reply'
import type { ExplicitUserDecision } from './tools-skilled/types'

type Card = Partial<Pick<ExplicitUserDecision, 'question' | 'body' | 'options' | 'questions'>> & {
  fields?: { label: string }[]
}

/** Why an end-to-end encrypted team does not take a card's words; nothing when it does. */
export function unsealedCard(teamId: string, card: Card) {
  const asked = [card, ...(card.questions ?? [])]
  const words = [
    card.body,
    ...asked.flatMap(({ question, options = [] }) => [question, ...options]),
    ...(card.fields ?? []).map(({ label }) => label),
  ]

  return plaintextRefused(teamId, ...words.filter((text) => !isSealedName(text)))
}

/**
 * Whether the card offered this choice. One the server writes itself comes as it is, also when an
 * agent offered the same words, which are sealed on the card.
 */
export const offered = (options: string[] | undefined, choice: string) =>
  Boolean(options?.includes(choice)) || isServerOption(choice)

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
    ...(said.choices ?? []).filter((choice) => !offered(options, choice)),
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
      'This team is end-to-end encrypted: update the app to answer or dismiss a question',
    )
}
