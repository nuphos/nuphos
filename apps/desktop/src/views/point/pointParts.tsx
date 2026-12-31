import { X } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { Kbd } from '../../components/ui/kbd'
import { t } from '../../i18n'
import { isImeEnter } from '../../lib/imeEnter'

import type { ReactNode } from 'react'

// What the Point and Ask cards share: key hints, the round buttons of the voice bar, and the
// question field.

export const ROUND =
  'flex size-[30px] shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40'
const GREY = `${ROUND} bg-surface-sunken text-main enabled:hover:bg-state-hover`

/** A floating card's face: the HUD's own, or the capsule's that draws its own. */
export const SURFACE =
  'border border-line-control bg-surface-raised text-main shadow-[0_16px_48px_-16px_rgba(0,0,0,0.4)]'
const FIELD =
  'w-full resize-none rounded-lg border border-line-control bg-surface-sunken px-2.5 py-2 text-[13px] text-main outline-none placeholder:text-quaternary focus:border-line-focus'

/** A key cap, then what it does. */
export function Hint({ combo, children }: { combo: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Kbd combo={combo} />
      {children}
    </span>
  )
}

export function Hints({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-tertiary">
      {children}
    </div>
  )
}

/** The Return key after a button's label, for the action Return takes. */
export function ReturnMark() {
  return (
    <span aria-hidden className="opacity-60">
      ↵
    </span>
  )
}

export function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className={GREY} aria-label={t('Cancel')} onClick={onClick}>
      <X className="size-4" />
    </button>
  )
}

/** A textarea that takes focus, sends on Return and keeps Shift+Return for a new line. */
export function QuestionField({
  value,
  onChange,
  onSubmit,
  className = FIELD,
}: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  className?: string
}) {
  const field = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const node = field.current

    node?.focus()
    node?.setSelectionRange(node.value.length, node.value.length)
  }, [])

  return (
    <textarea
      ref={field}
      value={value}
      rows={3}
      placeholder={t('What do you want to know about this?')}
      className={className}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey || isImeEnter(event.nativeEvent)) return
        event.preventDefault()
        onSubmit()
      }}
    />
  )
}
