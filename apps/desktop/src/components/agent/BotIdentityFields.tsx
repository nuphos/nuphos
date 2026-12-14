import { Loader2, Pencil } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../i18n'
import { botAvatarBackgroundColor } from '../../lib/botAvatarBackgrounds'
import { Modal } from '../Modal'
import { Button } from '../ui/button'

import { AgentAvatarGrid } from './AgentAvatarGrid'
import { AvatarBackgroundPicker } from './AvatarBackgroundPicker'
import { BotAvatarImage } from './BotAvatarImage'

import type { BotAvatarBackground } from '../../lib/botAvatarBackgrounds'
import type { BotAvatarFile } from '../../lib/botAvatars'
import type { ReactNode } from 'react'

/** Shared name and face controls for creating and editing a Bot. */
export function BotIdentityFields({
  name,
  onNameChange,
  avatar,
  onAvatarChange,
  background,
  onBackgroundChange,
  photo,
  busy,
  disabled = false,
  submitLabel,
  identityLocked = false,
  children,
  footer,
}: {
  name: string
  onNameChange: (name: string) => void
  avatar?: BotAvatarFile
  onAvatarChange: (avatar: BotAvatarFile) => void
  /** The tint a character sits on; a photo has none. */
  background: BotAvatarBackground
  onBackgroundChange: (background: BotAvatarBackground) => void
  photo?: string
  busy: boolean
  disabled?: boolean
  submitLabel: string
  /** A partially created Bot keeps its identity while setup is retried. */
  identityLocked?: boolean
  children?: ReactNode
  /** Shown beside the submit button, on its row: a create dialog's runtime. */
  footer?: ReactNode
}) {
  const [preview, setPreview] = useState<BotAvatarFile | null>(null)
  const [picking, setPicking] = useState(false)
  const shown = preview ?? avatar
  const face = (size: string) =>
    shown ? (
      <span className={`relative ${size} shrink-0`}>
        <span
          className="absolute inset-0 rounded-full"
          style={{ background: botAvatarBackgroundColor(background) }}
        />
        <BotAvatarImage file={shown} className={`relative ${size} object-contain`} />
      </span>
    ) : (
      <img src={photo} alt="" className={`${size} shrink-0 rounded-full object-cover`} />
    )

  return (
    <>
      <div className="flex items-center gap-3">
        {/* The face is picked in its own dialog, so the form stays short. */}
        <button
          type="button"
          aria-label={t('Change avatar')}
          title={t('Change avatar')}
          disabled={busy || identityLocked || !avatar}
          onClick={() => setPicking(true)}
          className="group relative shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default"
        >
          {face('size-10')}
          {/* Says the face is editable; a bare avatar doesn't read as a button. */}
          <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full border border-main bg-elevated text-secondary shadow-sm group-hover:text-main group-disabled:hidden">
            <Pencil className="size-2.5" strokeWidth={2.25} />
          </span>
        </button>
        <input
          aria-label={t('Bot name')}
          placeholder={t('Name')}
          autoFocus
          maxLength={120}
          value={name}
          disabled={busy || identityLocked}
          onChange={(event) => onNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') event.stopPropagation()
            if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault()
          }}
          className="min-w-0 flex-1 rounded-md border border-main bg-main px-3 py-2 text-[13px] text-main outline-none focus:border-line-focus"
        />
      </div>
      {children}
      <div className="flex items-end justify-end gap-3">
        {footer && <div className="min-w-0 flex-1">{footer}</div>}
        <Button
          type="submit"
          variant="neutral"
          size={footer ? 'md' : 'sm'}
          disabled={busy || disabled || !name.trim()}
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {submitLabel}
        </Button>
      </div>
      {picking && (
        <Modal
          open
          title={t('Change avatar')}
          appearance="prompt"
          width={440}
          focusFirstControl={false}
          onClose={() => setPicking(false)}
        >
          <div className="titlebar-no-drag flex flex-col gap-3 px-5 pt-1 pb-5">
            <div className="flex justify-center py-1">{face('size-16')}</div>
            <AgentAvatarGrid value={avatar} onChange={onAvatarChange} onPreview={setPreview} />
            <AvatarBackgroundPicker value={background} onChange={onBackgroundChange} />
            <div className="flex justify-end">
              <Button type="button" variant="neutral" size="sm" onClick={() => setPicking(false)}>
                {t('Done')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
