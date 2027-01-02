import { Check } from 'lucide-react'

import { t } from '../../i18n'

import { Field } from './shared'
import { inputClasses } from './styles'

/** Where the dialog is: choosing the agent, then installing and signing in. */
export function Stepper({ step }: { step: number }) {
  return (
    <ol className="grid grid-cols-2 gap-1.5 px-5 text-xs">
      {[t('Choose'), t('Install & sign in')].map((name, index) => (
        <li
          key={name}
          aria-current={index === step ? 'step' : undefined}
          className={index === step ? 'font-medium text-main' : 'text-tertiary'}
        >
          <span
            className={`mb-1.5 block h-0.5 rounded-full ${index <= step ? 'bg-[rgb(var(--color-text-base))]' : 'bg-state-selected'}`}
          />
          {name}
        </li>
      ))}
    </ol>
  )
}

export function AccountReady({ name, computer }: { name: string; computer: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-5 py-8 text-center" role="status">
      <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-success text-white">
        <Check className="h-6 w-6" strokeWidth={3} />
      </span>
      <p className="text-[15px] font-medium text-main">
        {t('{name} is ready on {computer}', { name, computer })}
      </p>
      <p className="text-[13px] text-secondary">{t('Bots and tasks can now run on it.')}</p>
    </div>
  )
}

export function NameField({
  value,
  taken,
  disabled,
  onChange,
}: {
  value: string
  /** Another account on the computer already has it. */
  taken: boolean
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <Field
      label={t('Name')}
      hint={
        taken
          ? t('Another runtime on this computer already has this name.')
          : t(
              'How this runtime appears on the computer and when choosing a runtime for a Bot or task.',
            )
      }
    >
      <input
        aria-label={t('Runtime name')}
        className={inputClasses}
        value={value}
        maxLength={100}
        required
        spellCheck={false}
        autoComplete="off"
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  )
}
