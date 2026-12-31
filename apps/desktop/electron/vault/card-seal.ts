// A question card in an end-to-end encrypted team (nuphos/nuphos#7147).

import { redactTokenShapesSync } from '../../../backend/src/lib/secrets/scan-sync.ts'

import { sealName } from './envelope.ts'
import { eachText } from './turn-seal.ts'

import type { Fields } from './turn-seal.ts'
import type { Bound } from './turns.ts'

/** The tools that write a question card. */
export const CARDS = new Set(['request_user_decision', 'update_user_decision'])
/** The tools that can answer with what the person said. */
export const ANSWERED = ['update_user_decision', 'withdraw_user_decision', 'list_user_decisions']
/** What of a card the server reads. All else on it is words. */
const READ = new Set([
  'label',
  'category',
  'requestId',
  'files',
  'providers',
  'credentials',
  'secretName',
  'site',
  'device',
  'about',
  'expiresAt',
])

/** A card's words sealed as names are: it shows in the Inbox and in a chat too. */
export function cardSealed(args: Fields, { teamId, version, key }: Bound): Fields {
  // A field of a secure card says what to type in its `label`; its `name` is a file's.
  const seal = (text: string, field: string) =>
    field === 'name' || !text.trim()
      ? text
      : sealName(key, version, teamId, redactTokenShapesSync(text).trim())

  return Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name,
      READ.has(name) ? value : eachText(value, seal, name),
    ]),
  )
}
