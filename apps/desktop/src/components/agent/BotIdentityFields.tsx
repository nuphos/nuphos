import { Loader2, Pencil } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../i18n'
import { botAvatarBackgroundColor } from '../../lib/botAvatarBackgrounds'
import { isImeEnter } from '../../lib/imeEnter'
import { Field } from '../../views/settings/shared'
import { inputClasses } from '../../views/settings/styles'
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
  faces,
  busy,
  disabled = false,
  submitLabel,
  identityLocked = false,
  children,
}: {
  name: string
  onNameChange: (name: string) => void
  avatar: BotAvatarFile
  onAvatarChange: (avatar: BotAvatarFile) => void
  /** The tint the character sits on. */
  background: BotAvatarBackground
  onBackgroundChange: (background: BotAvatarBackground) => void
  /** Faces and backgrounds this team cannot pick. */
  faces: readonly string[]
  busy: boolean
  disabled?: boolean
  submitLabel: string
  /** A partially created Bot keeps its identity while setup is retried. */
  identityLocked?: boolean
  /** Fields under the name, such as Public and the Runtime. */
  children?: ReactNode
}) {
  const [preview, setPreview] = useState<BotAvatarFile | null>(null)
  const [picking, setPicking] = useState(false)
  const shown = preview ?? avatar
  // Flex so the span takes its size inside the avatar button, where it would otherwise stay
  // inline and leave the tint disc squeezed off to one side.
  const face = (size: string) => (
    <span className={`relative flex ${size} shrink-0`}>
      <span
        className="absolute inset-0 rounded-full"
        style={{ background: botAvatarBackgroundColor(background) }}
      />
      <BotAvatarImage file={shown} className={`relative ${size} object-contain`} />
    </span>
  )

  return (
    <>
      {/* The face is picked in its own dialog, so the form stays short. */}
      <button
        type="button"
        aria-label={t('Change avatar')}
        title={t('Change avatar')}
        disabled={busy || identityLocked}
        onClick={() => setPicking(true)}
        className="group relative self-center rounded-full outline-none focus-visible:ring-1 focus-visible:ring-line-focus disabled:cursor-default"
      >
        {face('size-16')}
        {/* Says the face is editable; a bare avatar doesn't read as a button. */}
        <span className="absolute -right-0.5 -bottom-0.5 flex size-5 items-center justify-center rounded-full border border-main bg-elevated text-secondary shadow-sm group-hover:text-main group-disabled:hidden">
          <Pencil className="size-3" strokeWidth={2.25} />
        </span>
      </button>
      <Field label={t('Name')}>
        <input
          aria-label={t('Bot name')}
          autoFocus
          // The modal would otherwise land on the avatar button, the first control.
          data-autofocus
          maxLength={120}
          value={name}
          disabled={busy || identityLocked}
          onChange={(event) => onNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') event.stopPropagation()
            if (event.key === 'Enter' && isImeEnter(event.nativeEvent)) event.preventDefault()
          }}
          className={inputClasses}
        />
      </Field>
      {children}
      <div className="flex justify-end">
        <Button
          type="submit"
          variant="neutral"
          size="sm"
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
            <AgentAvatarGrid
              value={avatar}
              onChange={onAvatarChange}
              onPreview={setPreview}
              faces={faces}
            />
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
