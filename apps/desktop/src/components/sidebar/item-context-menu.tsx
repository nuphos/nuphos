import {
  Archive,
  Bell,
  BellOff,
  Bot,
  Hash,
  Link2,
  LogOut,
  Pencil,
  SmilePlus,
  Pin,
  PinOff,
  Star,
  StarOff,
  Unlink,
} from 'lucide-react'

import { api } from '../../api'
import { useCurrentUser } from '../../hooks/useCurrentUser'
import { t } from '../../i18n'
import { askBotFace } from '../../lib/botDetailsPanel'
import { copyLinkWithFeedback } from '../../lib/copyLink'
import { leaveSession } from '../agent/channelPeople'
import { agentSessionUrl } from '../agent/sessionUrl'
import { makeBot } from '../channels/botChannel'
import { ContextMenu } from '../ContextMenu'
import { toast } from '../ui/toast'

import { groupPhotoMenuItems } from './group-photo-change'
import { canBecomeBot } from './make-bot'

import type { Item, ItemMenuRequest } from './types'
import type { SidebarFavorite } from '../../lib/sidebarFavorites'

export function SidebarItemContextMenu({
  menu,
  teamId,
  onClose,
  canFavorite,
  favoriteMatch,
  toggleFavorite,
  archiveChat,
  confirmArchiveBot,
  confirmLeaveTask,
  unlinkChat,
  renameChat,
  changeGroupPhoto,
  editBot,
}: {
  menu: ItemMenuRequest
  teamId: string
  onClose: () => void
  canFavorite: (item: Item) => boolean
  favoriteMatch: (item: Item) => SidebarFavorite | undefined
  toggleFavorite: (item: Item) => void
  renameChat: (sessionId: string, title: string) => void
  /** Opens this Bot's chat, when it is not the one showing, and its settings beside it. */
  editBot: (botId: string) => void
  archiveChat: (sessionId: string) => Promise<void>
  confirmArchiveBot: (sessionId: string) => void
  confirmLeaveTask: (sessionId: string) => void
  unlinkChat: (sessionId: string) => Promise<void>
  changeGroupPhoto: Parameters<typeof groupPhotoMenuItems>[2]
}) {
  // A Bot's channel shares its pin controls with the Bot row.
  const channel = menu.item.channel === true
  // A Bot is a Bot in either section (its chat or itself); otherwise a Task or a group chat.
  const noun = menu.item.bot || menu.item.botChannelOf ? 'bot' : channel ? 'chat' : 'task'
  const pinLabels = {
    bot: [t('Pin Bot'), t('Unpin Bot')],
    chat: [t('Pin chat'), t('Unpin chat')],
    task: [t('Add to Favorites'), t('Remove from Favorites')],
  }
  const [pinLabel, unpinLabel] = pinLabels[noun]
  const sessionId = menu.item.key.slice('agent-session:'.length)
  // A Bot's chat row stands for the Bot: its ID, name and face are the Bot's.
  const botId = menu.item.botChannelOf ?? sessionId
  const viewerId = useCurrentUser()?.id ?? ''

  return (
    <ContextMenu
      x={menu.x}
      y={menu.y}
      onClose={onClose}
      items={[
        ...(canFavorite(menu.item)
          ? [
              favoriteMatch(menu.item)
                ? {
                    key: 'unfavorite',
                    label: unpinLabel,
                    icon: noun === 'task' ? StarOff : PinOff,
                    onSelect: () => toggleFavorite(menu.item),
                  }
                : {
                    key: 'favorite',
                    label: pinLabel,
                    icon: noun === 'task' ? Star : Pin,
                    onSelect: () => toggleFavorite(menu.item),
                  },
            ]
          : []),
        ...(menu.item.key.startsWith('agent-session:')
          ? [
              {
                key: 'copy-link',
                label: t('Copy link'),
                icon: Link2,
                onSelect: () =>
                  copy(
                    agentSessionUrl(teamId, menu.item.key.slice('agent-session:'.length)),
                    'Link',
                  ),
              },
              {
                key: 'copy-session-id',
                label: COPY_ID[noun](),
                icon: Hash,
                onSelect: () => copy(botId, noun),
              },
              ...(menu.item.readOnlyChat
                ? []
                : [
                    {
                      key: 'rename',
                      label: RENAME[noun](),
                      icon: Pencil,
                      // A Bot's chat is named after the Bot, so Edit opens that Bot's settings.
                      onSelect: () =>
                        noun === 'bot' ? editBot(botId) : renameChat(botId, menu.item.label),
                    },
                    // A Bot's chat wears the Bot's face, so its row changes the Bot's.
                    ...(noun === 'bot'
                      ? [
                          {
                            key: 'change-avatar',
                            label: t('Change avatar'),
                            icon: SmilePlus,
                            onSelect: () => {
                              askBotFace(botId)
                              editBot(botId)
                            },
                          },
                        ]
                      : []),
                    ...(noun === 'chat'
                      ? groupPhotoMenuItems(menu.item, sessionId, changeGroupPhoto)
                      : []),
                  ]),
              ...(menu.item.parentKey && !menu.item.readOnlyChat
                ? [
                    {
                      key: 'unlink',
                      label: t('Unlink from parent'),
                      icon: Unlink,
                      onSelect: () => unlinkChat(menu.item.key.slice('agent-session:'.length)),
                    },
                  ]
                : []),
            ]
          : []),
        ...(!channel &&
        menu.item.key.startsWith('agent-session:') &&
        menu.item.watching !== undefined
          ? [
              {
                key: 'watch',
                label: menu.item.watching
                  ? noun === 'bot'
                    ? t('Unwatch Bot')
                    : t('Unwatch task')
                  : noun === 'bot'
                    ? t('Watch Bot')
                    : t('Watch task'),
                icon: menu.item.watching ? BellOff : Bell,
                onSelect: () => watchChat(menu.item, teamId),
              },
            ]
          : []),
        // A Task becomes a Bot from its row too, as from its session's menu; a sub-task does not.
        ...(canBecomeBot(menu.item)
          ? [
              {
                key: 'make-bot',
                label: t('Make this a Bot'),
                icon: Bot,
                onSelect: () => void makeBot(teamId, sessionId),
              },
            ]
          : []),
        // A group chat is left, by its owner too; it outlives whoever leaves it.
        ...(noun === 'chat'
          ? [
              {
                key: 'leave',
                label: t('Leave chat'),
                icon: LogOut,
                onSelect: () =>
                  void leaveSession(sessionId, teamId, viewerId).catch((err: unknown) =>
                    toast.apiError(t('Could not leave chat'), err),
                  ),
              },
            ]
          : []),
        // So is someone else's Task; leaving may cost access, so it asks first.
        ...(noun === 'task' && menu.item.leavable
          ? [
              {
                key: 'leave',
                label: t('Leave task'),
                icon: LogOut,
                onSelect: () => confirmLeaveTask(sessionId),
              },
            ]
          : []),
        ...(noun !== 'chat' &&
        menu.item.key.startsWith('agent-session:') &&
        // Someone else's Task is archived for you alone.
        (!menu.item.readOnlyChat || menu.item.managedChat || menu.item.leavable)
          ? [
              {
                key: 'archive',
                label: ARCHIVE[noun](),
                icon: Archive,
                // A Bot goes with its chat; the server archives both. Its Task row
                // reads as a Task, so it asks first.
                onSelect: () =>
                  menu.item.task && menu.item.bot
                    ? confirmArchiveBot(sessionId)
                    : void archiveChat(sessionId),
              },
            ]
          : []),
      ]}
    />
  )
}

// The sidebar's poll picks the new state up; nothing to refresh by hand.
function watchChat(item: Item, teamId: string) {
  const watching = !item.watching

  api
    .agentSetConversationWatched(item.key.slice('agent-session:'.length), watching, teamId)
    .catch((err: unknown) => {
      const bot = Boolean(item.bot || item.botChannelOf)

      toast.apiError(
        bot
          ? watching
            ? t('Could not watch Bot')
            : t('Could not unwatch Bot')
          : watching
            ? t('Could not watch task')
            : t('Could not unwatch task'),
        err,
      )
    })
}

const COPY_ID = {
  task: () => t('Copy task ID'),
  bot: () => t('Copy Bot ID'),
  chat: () => t('Copy chat ID'),
}
const RENAME = {
  task: () => t('Rename task'),
  bot: () => t('Edit Bot'),
  chat: () => t('Rename chat'),
}
const ARCHIVE = {
  task: () => t('Archive Task'),
  bot: () => t('Archive Bot'),
}
const COPIED = {
  Link: () => t('Link copied'),
  task: () => t('Task ID copied'),
  bot: () => t('Bot ID copied'),
  chat: () => t('Chat ID copied'),
}

function copy(value: string, what: keyof typeof COPIED) {
  void copyLinkWithFeedback(value, (text) => navigator.clipboard.writeText(text), {
    onSuccess: () =>
      toast.success(COPIED[what](), undefined, {
        timeoutMs: 1200,
        dedupe: false,
      }),
    onError: () =>
      toast.error(
        what === 'Link'
          ? t('Could not copy link')
          : what === 'chat'
            ? t('Could not copy chat ID')
            : what === 'bot'
              ? t('Could not copy Bot ID')
              : t('Could not copy task ID'),
        t('Clipboard was blocked.'),
      ),
  })
}
