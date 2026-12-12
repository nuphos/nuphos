import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api, parseAtlasError } from '../../api'
import { t } from '../../i18n'
import { queryKeys } from '../../lib/query/keys'
import { AvatarPicker } from '../../views/settings/AvatarPicker'
import { Modal } from '../Modal'

import { ChatHeaderIcon } from './channelParts'
import { groupPhotoSrc } from './groupPhotoSrc'
import { refreshChannel } from './useChannel'

import type { AgentConversation } from '../../api'

export function GroupPhotoButton({
  teamId,
  chat,
  title,
}: {
  teamId: string
  chat: Pick<AgentConversation, 'sessionId' | 'faces' | 'groupPhoto'>
  title: string
}) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)

  async function save(image: Uint8Array | null) {
    try {
      await api.agentSetGroupPhoto(chat.sessionId, image, teamId)
    } catch (error) {
      const { code, message } = parseAtlasError(error)
      const fallback = image ? t('Could not save the photo') : t('Could not remove photo')

      throw new Error(code ? message : fallback, { cause: error })
    }
    setOpen(false)
    await Promise.all([
      refreshChannel(client, teamId, chat.sessionId),
      client.invalidateQueries({ queryKey: queryKeys.agentSessions(teamId) }),
    ])
  }

  return (
    <>
      <button
        type="button"
        aria-label={t('Change photo')}
        title={t('Change photo')}
        className="titlebar-no-drag shrink-0 rounded-full outline-none hover:ring-2 hover:ring-line-focus focus-visible:ring-2 focus-visible:ring-line-focus"
        onClick={() => setOpen(true)}
      >
        <ChatHeaderIcon
          faces={chat.faces}
          groupPhoto={chat.groupPhoto}
          title={title}
          loading={false}
        />
      </button>
      {open && (
        <Modal
          open
          title={t('Change photo')}
          appearance="prompt"
          width={400}
          onClose={() => setOpen(false)}
        >
          <div className="px-5 pt-1 pb-5">
            <AvatarPicker
              src={groupPhotoSrc(chat.groupPhoto)}
              name={title}
              onUpload={save}
              onRemove={() => save(null)}
            />
          </div>
        </Modal>
      )}
    </>
  )
}
