import { Popover } from '@base-ui/react/popover'
import { ImagePlus, Pencil } from 'lucide-react'
import { useEffect, useState } from 'react'

import { t } from '../../i18n'
import { botAvatarBackgroundColor } from '../../lib/botAvatarBackgrounds'
import { AvatarCropDialog } from '../../views/settings/AvatarCropDialog'
import { AVATAR_PHOTO_TYPES, validatePhoto } from '../../views/settings/avatarPhoto'
import { AvatarBackgroundPicker } from '../agent/AvatarBackgroundPicker'
import { BotAvatarImage } from '../agent/BotAvatarImage'
import { toast } from '../ui/toast'

import { FaceCarousel } from './FaceCarousel'

import type { BotAvatarBackground } from '../../lib/botAvatarBackgrounds'
import type { BotAvatarFile } from '../../lib/botAvatars'
import type { DragEvent } from 'react'

function photoFile(file: File | undefined): File | null {
  if (!file) return null
  const problem = validatePhoto(file)

  if (!problem) return file
  toast.error(problem)

  return null
}

/**
 * The Bot's face: a small picture that opens a carousel, a row of tints, and a
 * place to drop your own image. Nothing of that sits open on the panel. A step
 * is kept here until the popover closes, so flicking through faces is one save.
 */
export function BotFacePicker({
  file,
  photo,
  background,
  faces,
  requestedOpen = 0,
  onPick,
  onUpload,
}: {
  /** The character in the carousel. A photo still has one, so the arrows have somewhere to start. */
  file: BotAvatarFile
  /** Set when the Bot wears an uploaded picture; the button shows that until a character is picked. */
  photo?: string
  background: BotAvatarBackground
  /** The names of the faces this team can pick. */
  faces: readonly string[]
  /** Bumps when a menu asks for the picker; each new value opens it. */
  requestedOpen?: number
  onPick: (file: BotAvatarFile, background: BotAvatarBackground) => void
  onUpload: (image: Uint8Array) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [crop, setCrop] = useState<File | null>(null)
  const [picked, setPicked] = useState<BotAvatarFile>()
  const [draftBackground, setDraftBackground] = useState(background)
  const [seenRequest, setSeenRequest] = useState(requestedOpen)

  if (requestedOpen !== seenRequest) {
    setSeenRequest(requestedOpen)
    if (requestedOpen) {
      setPicked(undefined)
      setDraftBackground(background)
      setOpen(true)
    }
  }
  const draftFile = picked ?? file
  // A photo stays until a character is picked: a tint alone would replace it.
  const tintable = !photo || picked !== undefined

  useEffect(() => {
    if (!open) return
    const onPaste = (event: ClipboardEvent) => {
      const pasted = photoFile(event.clipboardData?.files[0])

      if (!pasted) return
      event.preventDefault()
      setCrop(pasted)
    }

    document.addEventListener('paste', onPaste)

    return () => document.removeEventListener('paste', onPaste)
  }, [open])

  function take(candidate: File | undefined) {
    const accepted = photoFile(candidate)

    if (accepted) setCrop(accepted)
  }

  function onDrop(event: DragEvent) {
    event.preventDefault()
    take(event.dataTransfer.files[0])
  }

  function onOpenChange(next: boolean) {
    if (next) {
      setPicked(undefined)
      setDraftBackground(background)
      setOpen(true)

      return
    }
    const changed = photo
      ? picked !== undefined
      : draftFile !== file || draftBackground !== background

    setOpen(false)
    if (changed) onPick(draftFile, draftBackground)
  }

  return (
    <>
      <Popover.Root open={open} onOpenChange={onOpenChange}>
        <Popover.Trigger
          aria-label={t('Change avatar')}
          className="group/face relative size-10 shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <span
            className="block size-10 overflow-hidden"
            style={{ borderRadius: '50%', background: botAvatarBackgroundColor(background) }}
          >
            {photo ? (
              <img src={photo} alt="" className="block size-full object-cover" />
            ) : (
              <BotAvatarImage file={file} className="block size-full object-cover" />
            )}
          </span>
          <span className="pointer-events-none absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-main text-secondary opacity-0 shadow-sm ring-1 ring-line-control transition-opacity group-hover/face:opacity-100 group-focus-visible/face:opacity-100 group-data-[popup-open]/face:opacity-100">
            <Pencil className="size-2.5" />
          </span>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="start" sideOffset={8} className="z-floating">
            <Popover.Popup
              role="dialog"
              aria-label={t('Change avatar')}
              onDragOver={(event) => event.preventDefault()}
              onDrop={onDrop}
              className="w-[19rem] rounded-xl border border-line-control/60 bg-main p-3 shadow-[0_10px_28px_-6px_rgba(0,0,0,0.45)] outline-none"
            >
              <FaceCarousel
                file={draftFile}
                background={draftBackground}
                faces={faces}
                onPick={setPicked}
              />
              {tintable && (
                <div className="mt-3">
                  <AvatarBackgroundPicker
                    value={draftBackground}
                    dots
                    start
                    onChange={setDraftBackground}
                  />
                </div>
              )}
              <label className="mt-3 flex cursor-pointer items-center gap-1.5 text-[12px] text-tertiary hover:text-secondary">
                <ImagePlus className="size-3.5 shrink-0" />
                {t('Upload photo')}
                <input
                  type="file"
                  accept={AVATAR_PHOTO_TYPES.join(',')}
                  className="sr-only"
                  onChange={(event) => {
                    take(event.target.files?.[0])
                    event.target.value = ''
                  }}
                />
              </label>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {crop && (
        <AvatarCropDialog
          kind="photo"
          file={crop}
          onSave={onUpload}
          onClose={() => setCrop(null)}
        />
      )}
    </>
  )
}
