// What an end-to-end encrypted team's agent says through a messaging tool (nuphos/nuphos#7259):
// its text is sealed for the conversation that stores it, and a name as names are.

import { randomUUID } from 'node:crypto'

import { delegationThreadId } from '../../../backend/src/lib/agent/delegation-id.ts'
import { redactTokenShapesSync } from '../../../backend/src/lib/secrets/scan-sync.ts'

import { NAME, sealField, sealName } from './envelope.ts'
import { record } from './turn-seal.ts'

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
  ['render_chart', { title: named }],
  ['render_artifact', { title: named }],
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

/** As long as `value`, which the backend checks, and says nothing else of it. */
const blanked = (value: unknown) =>
  typeof value === 'string' ? '-'.repeat(value.length) : value === undefined ? undefined : null
const list = (value: unknown, one: (item: Fields) => unknown) =>
  Array.isArray(value) ? value.map((item) => one(record(item) ?? {})) : undefined

/**
 * The apps draw a chart from the agent's own call, so the backend only has its shape to check:
 * its columns are numbered, its numbers are 0 and its words are blanked.
 */
function chart({ label, type, title, description, xKey, series, data }: Fields): Fields {
  const columns = new Map<unknown, string>()
  const column = (name: unknown) => {
    if (typeof name !== 'string' || !name) return blanked(name)
    if (!columns.has(name)) columns.set(name, `column ${columns.size + 1}`)

    return columns.get(name)
  }
  const cell = (value: unknown) =>
    typeof value === 'number' ? 0 : value === null ? null : (blanked(value) ?? false)

  return {
    label,
    type,
    title,
    description: blanked(description),
    xKey: column(xKey),
    series: list(series, ({ key, label: name }) => ({ key: column(key), label: blanked(name) })),
    data: list(data, (row) =>
      Object.fromEntries(Object.entries(row).map(([name, one]) => [column(name), cell(one)])),
    ),
  }
}
/** The apps show an artifact from the agent's own call too. */
const artifact = ({ label, artifactId, title, kind, content }: Fields): Fields => ({
  label,
  artifactId,
  title,
  kind,
  content: blanked(content),
})
/** The calls that leave as something other than the agent wrote, before their texts are sealed. */
const SENT = new Map<string, (args: Fields) => Fields>([
  ['create_thread', delegated],
  ['render_chart', chart],
  ['render_artifact', artifact],
])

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
  const said = SENT.get(name)?.(args) ?? args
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
