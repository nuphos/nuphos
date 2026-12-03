import { Loader2 } from 'lucide-react'

import { t } from '../../i18n'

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

/** The computer's own agent being installed, which has no name to choose first. */
export function Starting({ name }: { name: string }) {
  return (
    <div
      className="flex items-center gap-2 px-5 py-8 text-[13px] text-secondary"
      role="status"
      aria-live="polite"
    >
      <Loader2 className="h-3.5 w-3.5 animate-spin" />
      {t('Starting {name}…', { name })}
    </div>
  )
}
