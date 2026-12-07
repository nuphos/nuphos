import clsx from 'clsx'
import { ChevronRight, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../../i18n'

import { avatarFace, lineDiff, settingsChanges } from './settingsChanges'

import type { ToolPart } from './parts'
import type { SettingsChange } from './settingsChanges'

const LABELS = {
  name: () => t('Name'),
  avatar: () => t('Avatar'),
  instructions: () => t('Instructions'),
}
const LINE = {
  same: 'text-secondary',
  removed: 'bg-error/10 text-error',
  added: 'bg-success/10 text-success',
}
// Colour is not the only cue: each line carries a sign, and a screen reader says it.
const SIGN = { same: ' ', removed: '−', added: '+' }
const SIGN_LABEL = { same: () => '', removed: () => t('Removed'), added: () => t('Added') }

function Value({
  field,
  text,
  struck,
}: {
  field: SettingsChange['field']
  text: string
  struck?: boolean
}) {
  const face = field === 'avatar' ? avatarFace(text) : null
  // A face outside the catalog is a photo someone uploaded; its address is no use to read.
  const label = face?.label ?? (field === 'avatar' && text ? t('Custom') : text || t('Empty'))

  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 break-words',
        struck ? 'text-tertiary line-through' : 'text-main',
      )}
    >
      {face && <img src={`/bot-avatars/${face.file}`} alt="" className="size-5 rounded-full" />}
      {label}
    </span>
  )
}

function Instructions({ change }: { change: SettingsChange }) {
  const [open, setOpen] = useState(false)

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1 rounded text-[12.5px] text-secondary hover:text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <ChevronRight
          aria-hidden
          className={clsx(
            'size-3.5 transition-transform motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
        {open ? t('Hide changes') : t('Show changes')}
      </button>
      {open && (
        <pre className="mt-1.5 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-surface-sunken py-1 font-sans text-[12.5px] leading-5">
          {lineDiff(change.from, change.to).map((line, i) => (
            <span key={i} className={clsx('flex gap-2 px-2.5', LINE[line.kind])}>
              <span aria-hidden className="w-3 shrink-0 select-none">
                {SIGN[line.kind]}
              </span>
              <span className="sr-only">{SIGN_LABEL[line.kind]()}</span>
              <span className="min-w-0 flex-1">{line.text || ' '}</span>
            </span>
          ))}
        </pre>
      )}
    </div>
  )
}

/** What a Bot changed about itself in a chat: each field before and after, long instructions as a diff. */
export function SettingsChangeCard({ part }: { part: ToolPart }) {
  const changes = settingsChanges(part)

  if (changes.length === 0) return null

  return (
    <div className="t-chat-card-in w-full max-w-[520px] overflow-hidden rounded-xl border border-line-control bg-state-selected">
      <div className="flex items-center gap-2 px-3.5 pt-3 text-[13px] font-medium text-main">
        <SlidersHorizontal aria-hidden className="size-4 text-tertiary" strokeWidth={1.75} />
        {t('Settings changed')}
      </div>
      <dl className="flex flex-col gap-2.5 px-3.5 py-3 text-[13px]">
        {changes.map((change) => (
          <div key={change.field} className="flex flex-col gap-1">
            <dt className="text-[12px] text-tertiary">{LABELS[change.field]()}</dt>
            <dd className="m-0">
              {change.field === 'instructions' ? (
                <Instructions change={change} />
              ) : (
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <Value field={change.field} text={change.from} struck />
                  <span aria-hidden className="text-tertiary">
                    →
                  </span>
                  <Value field={change.field} text={change.to} />
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
