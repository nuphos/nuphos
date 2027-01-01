// Of a sealed turn's updates that say nothing of the work, what the server reads and no more
// (nuphos/nuphos#7150): settings, usage, an interruption, a steer's echo and a session's own news.

import { failureText } from './failure.ts'
import { answered, only, record } from './turn-seal.ts'

import type { Fields, Seal } from './turn-seal.ts'

export type Update = {
  sessionUpdate?: unknown
  content?: { text?: unknown }
  id?: unknown
  text?: unknown
  _meta?: Fields
  [field: string]: unknown
}

const list = (value: unknown, change: (one: unknown) => unknown) =>
  Array.isArray(value) ? value.map(change) : []

/** Just the numbers of a count of tokens. */
const counts = (value: unknown) =>
  Object.fromEntries(Object.entries(record(value) ?? {}).filter(([, n]) => typeof n === 'number'))

/** What the server reads of the updates that say nothing of the work, by their kind. */
export const READ: Record<string, (update: Update, seal: Seal) => Fields> = {
  config_option_update: ({ configOptions }) => ({
    configOptions: list(configOptions, (option) => ({
      ...only(option, 'id', 'category', 'name', 'currentValue', 'description'),
      options: list(record(option)?.options, (one) => only(one, 'value', 'name', 'description')),
    })),
  }),
  openab_session_interrupted: ({ reason, message }, seal) => ({
    reason,
    message: failureText(message, seal),
  }),
  // Its text is sealed before it gets here.
  steering_message: ({ id, text }) => ({ id, text }),
  turn_usage: ({ usage, quota, stopReason }) => ({
    stopReason,
    ...(record(usage) && { usage: counts(usage) }),
    ...(record(quota) && {
      quota: {
        model_usage: list(record(quota)?.model_usage, (one) => ({
          ...only(one, 'model'),
          token_count: counts(record(one)?.token_count),
        })),
      },
    }),
  }),
  usage_update: ({ _meta }) => {
    const origin = record(_meta?.['_claude/origin'])

    return origin ? { _meta: { '_claude/origin': only(origin, 'kind') } } : {}
  },
}

/** What the server reads of a session's own news, with the next prompt it suggests sealed. */
export function news(meta: unknown, seal: Seal) {
  const fields = only(meta, 'ai.nuphos/turnTiming', 'ai.nuphos/sessionState')
  const suggested = record(record(meta)?.['ai.nuphos/promptSuggestion'])?.suggestion
  const codex = record(record(meta)?.codex)

  return {
    ...fields,
    ...(typeof suggested === 'string' && {
      'ai.nuphos/promptSuggestion': { suggestion: answered(suggested, seal) },
    }),
    ...(codex && {
      codex: {
        threadStatus: only(codex.threadStatus, 'type'),
        error: only(codex.error, 'willRetry'),
      },
    }),
  }
}
