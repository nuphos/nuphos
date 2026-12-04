import clsx from 'clsx'

import { t } from '../../../i18n'
import { QUOTA_FILL_CLASS, QUOTA_LABEL_CLASS } from '../../../views/settings/runtimePresentation'

import { creditLeftPercent, creditUsedUp, formatCredit } from './creditNotice'

import type { FreeCredit } from './creditNotice'

/**
 * The free credit on the banner: the usage bar's own small meter (RuntimeUsageBar), with the
 * dollars left beside it instead of a reset, since the credit never resets.
 */
export function CreditMeter({ credit }: { credit: FreeCredit }) {
  const left = creditLeftPercent(credit)
  const tone = creditUsedUp(credit) ? 'exhausted' : 'warning'
  const amount = t('{amount} left', { amount: formatCredit(credit.remainingUsd) })

  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <span
        role="progressbar"
        aria-label={t('Free credit remaining')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
        aria-valuetext={amount}
        // A spent credit has no fill left to colour, so its track carries the red.
        className={clsx(
          'h-1.5 w-10 shrink-0 overflow-hidden rounded-full',
          tone === 'exhausted' ? 'bg-error/30' : 'bg-surface-sunken',
        )}
      >
        <span
          className={clsx('block h-full rounded-full', QUOTA_FILL_CLASS[tone])}
          style={{ width: `${String(left)}%` }}
        />
      </span>
      <span
        aria-hidden
        className={clsx('whitespace-nowrap text-xs tabular-nums', QUOTA_LABEL_CLASS[tone])}
      >
        {amount}
      </span>
    </span>
  )
}
