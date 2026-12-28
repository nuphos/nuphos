import { useId } from 'react'

import { t } from '../../i18n'
import { AppSelect } from '../ui/select'

export type BotPersona = 'gentle' | 'professional' | 'concise' | 'coach' | 'cheeky'

/** Where a Bot stands: one of our voices, or `custom` once its section was edited by hand. */
export type BotPersonaValue = BotPersona | 'custom'

const PERSONAS: readonly BotPersona[] = ['gentle', 'professional', 'concise', 'coach', 'cheeky']

function label(persona: BotPersonaValue) {
  switch (persona) {
    case 'gentle':
      return t('Gentle')
    case 'professional':
      return t('Professional')
    case 'concise':
      return t('Concise')
    case 'coach':
      return t('Coach')
    case 'cheeky':
      return t('Cheeky')
    case 'custom':
      return t('Custom')
  }
}

function description(persona: BotPersonaValue) {
  switch (persona) {
    case 'gentle':
      return t('Warm, plain and polite. Never teases.')
    case 'professional':
      return t('Courteous and exact, like an executive assistant.')
    case 'concise':
      return t('The shortest reply that is still complete.')
    case 'coach':
      return t('Encouraging, and keeps you moving on the next step.')
    case 'cheeky':
      return t('Playful and teasing, with attitude.')
    case 'custom':
      return t('Edited by hand in the instructions.')
  }
}

/**
 * How a Bot talks. Used when making a Bot and in its settings; there, `custom` shows that the
 * personality section was edited by hand, and picking a style replaces it.
 */
export function BotPersonaField({
  value,
  onChange,
  disabled,
  note,
  overBy = {},
}: {
  value: BotPersonaValue | null
  onChange: (persona: BotPersona) => void
  disabled?: boolean
  /** Extra line under the description of the chosen style. */
  note?: string
  /** Characters each style would put past the instructions limit; those styles cannot be picked. */
  overBy?: Partial<Record<BotPersona, number>>
}) {
  const labelId = useId()
  const selectId = useId()
  const options = [
    ...PERSONAS.map((persona) => ({
      value: persona,
      label: label(persona),
      description:
        persona !== value && (overBy[persona] ?? 0) > 0
          ? t('Too long: {count} characters over the limit.', { count: overBy[persona] ?? 0 })
          : description(persona),
      disabled: persona !== value && (overBy[persona] ?? 0) > 0,
    })),
    ...(value === 'custom'
      ? [{ value: 'custom', label: label('custom'), description: description('custom') }]
      : []),
  ]

  const hint = value
    ? [description(value), note].filter(Boolean).join(' ')
    : t('Pick a style to add a personality section to its instructions.')

  return (
    <div className="space-y-1.5">
      <label
        id={labelId}
        htmlFor={selectId}
        className="block text-[12.5px] font-medium text-secondary"
      >
        {t('Personality')}
      </label>
      <AppSelect
        id={selectId}
        ariaLabel={t('Personality')}
        value={value ?? ''}
        options={options}
        disabled={disabled}
        placeholder={t('No personality set')}
        onValueChange={(next) => {
          if (next !== 'custom' && next) onChange(next as BotPersona)
        }}
      />
      <p className="text-[12px] leading-relaxed text-tertiary">{hint}</p>
    </div>
  )
}
