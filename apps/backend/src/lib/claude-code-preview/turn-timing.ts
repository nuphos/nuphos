import { redactSecretsSync } from '@/lib/secrets/scan'

/**
 * Where a turn's time went, as the Nuphos ACP shim measured it around its agent
 * (`_meta["ai.nuphos/turnTiming"]` on a session_info_update, #7029).
 */
export type TurnTiming = {
  phase: 'first' | 'end'
  model?: string
  firstEventKind?: string
  promptToFirstEventMs?: number
  promptToFirstToolCallMs?: number
  promptToFirstToolRunningMs?: number
  promptToFirstToolResultMs?: number
  turnMs?: number
  retries?: number
  retryMessage?: string
  error?: { name?: string; message?: string; statusCode?: number }
}

const TIMING_MS = [
  'promptToFirstEventMs',
  'promptToFirstToolCallMs',
  'promptToFirstToolRunningMs',
  'promptToFirstToolResultMs',
  'turnMs',
] as const

// Masked before the cut, so a secret crossing it is seen whole.
const text = (value: unknown, max = 200) =>
  typeof value === 'string' && value
    ? redactSecretsSync(value.slice(0, max + 1_024)).slice(0, max)
    : undefined
const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined

/** The shim's turn timing from a session_info_update's `_meta`, keeping only the fields it defines. */
export function parseTurnTiming(meta: unknown): TurnTiming | null {
  if (!meta || typeof meta !== 'object') return null
  const raw = (meta as Record<string, unknown>)['ai.nuphos/turnTiming']

  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>

  if (value.phase !== 'first' && value.phase !== 'end') return null
  const timing: TurnTiming = { phase: value.phase }
  const model = text(value.model)
  const firstEventKind = text(value.firstEventKind, 64)
  const retries = count(value.retries)
  const retryMessage = text(value.retryMessage)

  if (model) timing.model = model
  if (firstEventKind) timing.firstEventKind = firstEventKind
  for (const key of TIMING_MS) {
    const ms = count(value[key])

    if (ms !== undefined) timing[key] = ms
  }
  if (retries !== undefined) timing.retries = retries
  if (retryMessage) timing.retryMessage = retryMessage
  if (value.error && typeof value.error === 'object') {
    const error = value.error as Record<string, unknown>
    const name = text(error.name, 64)
    const message = text(error.message)
    const statusCode = count(error.statusCode)

    timing.error = {
      ...(name ? { name } : {}),
      ...(message ? { message } : {}),
      ...(statusCode !== undefined ? { statusCode } : {}),
    }
  }

  return timing
}
