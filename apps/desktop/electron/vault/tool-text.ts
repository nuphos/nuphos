// What an end-to-end encrypted team's agent says through a messaging tool (nuphos/nuphos#7259):
// its text is sealed for the conversation that stores it, and a name as names are.

import { randomUUID } from 'node:crypto'

import { delegationThreadId } from '../../../backend/src/lib/agent/delegation-id.ts'
import { redactTokenShapesSync } from '../../../backend/src/lib/secrets/scan-sync.ts'

import { NAME, sealField, sealName } from './envelope.ts'

import type { Fields } from './turn-seal.ts'
import type { Bound } from './turns.ts'

type At = (args: Fields, turn: Bound) => unknown

const named: At = () => NAME
/** Each tool's texts and names, with the conversation each is stored in. */
const TEXT = new Map<string, Record<string, At>>([
  ['send_message_to_thread', { prompt: (args) => args.threadId }],
  [
    'create_thread',
    {
      prompt: (args, turn) => delegationThreadId(turn.conversationId, String(args.requestId)),
      title: named,
    },
  ],
  ['channel_post', { text: (args) => args.channelId }],
  ['channel_set_instructions', { instructions: (args) => args.channelId }],
  ['report_task', { summary: (_, turn) => turn.parentId }],
  ['update_self', { name: named }],
  ['create_bot', { name: named }],
  ['channel_create', { name: named }],
  ['todos', { title: (_, turn) => turn.conversationId }],
])
/** The key a tool's retry repeats, which the backend compares with the text it came with. */
const RETRY = new Map([
  ['create_thread', 'requestId'],
  ['report_task', 'report_id'],
])
/** What a tool cannot carry here: a post's card, a report's webhook data, words to search by. */
const UNSEALED = new Map([
  ['channel_post', 'decision'],
  ['report_task', 'data'],
  ['list_recent_conversations', 'search'],
])
/**
 * A new Task's call with a key, which names the Task its prompt is sealed for. `modelReason` is
 * for the card, which shows the agent's own call.
 */
const delegated = ({ modelReason: _reason, requestId, ...args }: Fields): Fields => ({
  ...args,
  requestId: typeof requestId === 'string' && requestId.trim() ? requestId.trim() : randomUUID(),
})

/** `text` without its keys, sealed for `recordId`. */
function sealedText(
  text: string,
  recordId: string,
  { teamId, version, key }: Bound,
  retry: unknown,
) {
  const said = redactTokenShapesSync(text)

  return recordId === NAME
    ? sealName(key, version, teamId, said.trim())
    : sealField(
        key,
        version,
        { teamId, kind: 'message', recordId, field: 'text' },
        said,
        typeof retry === 'string' ? retry : undefined,
      )
}

/**
 * The arguments of a messaging tool's call with its texts sealed, or why it cannot be sent;
 * nothing for any other tool.
 */
export function textSealed(
  name: string,
  args: Fields,
  turn: Bound,
): { said?: Fields; problem?: string } {
  const unsealed = UNSEALED.get(name)

  if (unsealed && args[unsealed] !== undefined)
    return { problem: `\`${unsealed}\` cannot be sealed: leave it out in an encrypted team.` }
  const texts = TEXT.get(name)

  if (!texts) return {}
  const said = name === 'create_thread' ? delegated(args) : args
  const words: Fields = {}

  for (const [field, at] of Object.entries(texts)) {
    const text = said[field]
    const recordId = at(said, turn)

    // The backend refuses a blank one, or clears by it, which it could not tell once sealed.
    if (text === undefined || (typeof text === 'string' && !text.trim())) continue
    if (typeof text !== 'string' || typeof recordId !== 'string')
      return { problem: `\`${field}\` could not be sealed here, so nothing was sent.` }
    words[field] = sealedText(text, recordId, turn, said[RETRY.get(name) ?? ''])
  }

  return { said: { ...said, ...words } }
}
