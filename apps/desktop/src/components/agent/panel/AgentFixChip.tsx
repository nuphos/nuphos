import clsx from 'clsx'
import { Loader2 } from 'lucide-react'

import { t } from '../../../i18n'

import { CHIP_GIVES_WAY, agentFixLabel } from './agentRowFix'

import type { AgentFix } from './agentRowFix'
import type { PickerFixes } from './usePickerFixes'

const CHIP = clsx(
  CHIP_GIVES_WAY,
  'inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-px text-[10.5px] font-medium normal-case leading-4 tracking-normal',
)

/** A sign-in waits for the viewer; asking someone else or looking again does not. */
function chipTone(fix: AgentFix): { still: string; press: string } {
  return fix.kind === 'signIn' || fix.kind === 'cli'
    ? {
        still: 'border-status-attention/30 bg-status-attention/5 text-status-attention',
        press:
          'border-status-attention/40 bg-status-attention/5 text-status-attention hover:border-status-attention/70',
      }
    : {
        still: 'border-warning/30 bg-warning/10 text-warning',
        press: 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/20',
      }
}

/** The fix as a button chip in a picker row. */
export function AgentFixChip({ fix, fixes }: { fix: AgentFix; fixes: PickerFixes }) {
  // Who to ask is said in the row's subtitle, where a long name can truncate.
  const ask = fix.kind === 'ask'
  const label = ask ? fixes.canAsk(fix) && t('Ask to sign in') : agentFixLabel(fix)

  if (!label) return null
  if (fixes.busy(fix) && !ask)
    return (
      <span className={clsx(CHIP, chipTone(fix).still)} role="status" title={t('Checking…')}>
        <Loader2
          aria-hidden
          className="h-2.5 w-2.5 shrink-0 animate-spin motion-reduce:animate-none"
        />
        <span className="truncate">{t('Checking…')}</span>
      </span>
    )

  return (
    <button
      type="button"
      title={label}
      className={clsx(CHIP, 'cursor-pointer transition-colors', chipTone(fix).press)}
      // Inside a menu item: the fix neither picks this agent nor lets the item act on its own.
      onPointerDown={(event) => event.stopPropagation()}
      disabled={fixes.busy(fix)}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        fixes.run(fix)
      }}
    >
      <span className="truncate">{label}</span>
    </button>
  )
}
