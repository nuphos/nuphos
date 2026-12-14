import { Camera } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../i18n'
import { GroupPhotoDialog } from '../channels/GroupPhotoButton'

import type { Item } from './types'
import type { AgentConversation } from '../../api'

type GroupPhotoTarget = Pick<AgentConversation, 'sessionId' | 'faces' | 'groupPhoto'> & {
  title: string
}

/** A group chat row's "Change photo", for whoever may change it from the chat's header. */
export function groupPhotoMenuItems(
  item: Item,
  sessionId: string,
  change: (target: GroupPhotoTarget) => void,
) {
  const chat = item.groupPhotoChat

  if (!chat) return []

  return [
    {
      key: 'change-photo',
      label: t('Change photo'),
      icon: Camera,
      onSelect: () => change({ ...chat, sessionId, title: item.label }),
    },
  ]
}

/** The header's photo picker, opened from a row's menu, which closes as it opens. */
export function useGroupPhotoChange(teamId: string) {
  const [target, setTarget] = useState<GroupPhotoTarget | null>(null)

  return {
    change: setTarget,
    dialog: target && (
      <GroupPhotoDialog
        key={target.sessionId}
        teamId={teamId}
        chat={target}
        title={target.title}
        onClose={() => setTarget(null)}
      />
    ),
  }
}
