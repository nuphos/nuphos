import { z } from 'zod'

import type { RuntimeDefaults } from './openab-acp-session'
import type { RuntimeModelCatalog } from './runtime-models'

export type SessionConfigOption = {
  id: string
  name: string
  kind: 'model' | 'effort' | 'fast'
  description?: string
  currentValue: string
  options: { value: string; name: string; description?: string }[]
}
export type SessionConfigState = {
  status: 'ready' | 'busy' | 'dormant' | 'unsupported' | 'offline'
  options: SessionConfigOption[]
  /** Why there are no options, when the runtime's catalog says. */
  reason?: NonNullable<RuntimeModelCatalog['reason']>
}
export type SessionConfigSelection = { configId: string; value: string }

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function configKind(option: Record<string, unknown>): SessionConfigOption['kind'] | null {
  if (option.category === 'model' || option.id === 'model') return 'model'
  if (
    ['reasoning_effort', 'effort', 'thinking'].includes(String(option.id)) ||
    option.category === 'thought_level'
  )
    return 'effort'
  if (['fast-mode', 'fast_mode', 'fast'].includes(String(option.id))) return 'fast'

  return null
}

/** Expose only runtime-advertised model controls, never permission or tool modes. */
export function parseSessionConfigOptions(value: unknown): SessionConfigOption[] {
  if (!Array.isArray(value)) throw new Error('Runtime did not return configuration options')

  return value.flatMap((raw) => {
    const option = record(raw)
    const kind = option && configKind(option)

    if (
      !option ||
      !kind ||
      typeof option.id !== 'string' ||
      typeof option.name !== 'string' ||
      typeof option.currentValue !== 'string' ||
      !Array.isArray(option.options)
    )
      return []
    const choices = option.options.flatMap((rawChoice: unknown) => {
      const choice = record(rawChoice)

      if (!choice || typeof choice.value !== 'string' || typeof choice.name !== 'string') return []

      return [
        {
          value: choice.value,
          name: choice.name,
          ...(typeof choice.description === 'string' ? { description: choice.description } : {}),
        },
      ]
    })

    return [
      {
        id: option.id,
        name: option.name,
        kind,
        currentValue: option.currentValue,
        options: choices,
        ...(typeof option.description === 'string' ? { description: option.description } : {}),
      },
    ]
  })
}

/** Model settings picked before a session exists, by option id. */
export const sessionConfigPickSchema = z
  .object({
    model: z.string().trim().max(500).optional(),
    effort: z.string().trim().min(1).max(100).optional(),
    fast: z.string().trim().min(1).max(100).optional(),
  })
  .strict()
  .transform(({ model, ...settings }) => (model ? { ...settings, model } : settings))

/**
 * The choices a refusal lists. A value alone can mislead: Claude Code's `opus` is the
 * newest Opus, while `claude-opus-5` is an older pinned one. So each shows its name and
 * the start of its description, where some agents put the version their alias stands for.
 */
export function choiceList(choices: SessionConfigOption['options']) {
  return choices
    .map(({ value, name, description }) => {
      const detail = [name, description?.split(' · ')[0]].filter((text) => text && text !== value)

      return detail.length ? `${value} (${detail.join(' — ')})` : value
    })
    .join(', ')
}

/**
 * Refusal wording when a caller asks for a model, effort or fast value the agent does not offer.
 * When the control has no options at all, say so instead of listing "none" as if it were a choice.
 */
export function unofferedChoiceMessage(
  subject: string,
  configId: string,
  value: string,
  choices: SessionConfigOption['options'],
) {
  const offered = choiceList(choices)

  if (offered)
    return `${configId} "${value}" is not offered by ${subject}. Choose one of: ${offered}.`

  return `${subject.slice(0, 1).toUpperCase()}${subject.slice(1)} does not offer a ${configId} choice. Omit ${configId}.`
}

/** The values a session confirmed, by kind, as the runtime takes them on creation. */
export function pickOf(options: SessionConfigOption[]): RuntimeDefaults {
  return Object.fromEntries(options.map((option) => [option.kind, option.currentValue]))
}

/**
 * A session's settings: what it last reported, or what it started with until it has, then any
 * queued change. A setting it no longer lists is not sent again: a runtime before 0.1.73
 * refuses the whole turn over one it does not offer.
 */
export function storedPick(attachment?: {
  runtimeDefaults?: RuntimeDefaults
  sessionConfig?: SessionConfigOption[]
  pendingSessionConfig?: RuntimeDefaults
}): RuntimeDefaults {
  const reported = attachment?.sessionConfig

  return {
    ...(reported?.length ? pickOf(reported) : attachment?.runtimeDefaults),
    ...attachment?.pendingSessionConfig,
  }
}
