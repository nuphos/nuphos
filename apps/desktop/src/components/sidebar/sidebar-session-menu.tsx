import { openBotSettings } from '../channels/botChannel'

import { SidebarItemContextMenu } from './item-context-menu'

import type { Item, ItemMenuRequest } from './types'
import type { ComponentProps } from 'react'

type MenuProps = ComponentProps<typeof SidebarItemContextMenu>

/** The session menu, including Edit Bot: switch to that Bot's chat unless it is already showing. */
export function SidebarSessionMenu({
  menu,
  setMenu,
  teamId,
  sessionId,
  items,
  onSelect,
  onRename,
  favorite,
  archiveChat,
  unlinkChat,
  menuProps,
}: {
  menu: ItemMenuRequest | null
  setMenu: (menu: ItemMenuRequest | null) => void
  teamId: string
  sessionId: string | null
  items: readonly Item[] | undefined
  onSelect: (key: string) => void
  onRename: (sessionId: string, title: string) => void
  favorite: Pick<MenuProps, 'canFavorite' | 'favoriteMatch' | 'toggleFavorite'>
  archiveChat: MenuProps['archiveChat']
  unlinkChat: MenuProps['unlinkChat']
  menuProps: Pick<MenuProps, 'confirmArchiveBot' | 'confirmLeaveTask' | 'changeGroupPhoto'>
}) {
  if (!menu) return null
  const rows = items ?? []
  const here = (botId: string) =>
    rows.some(
      (item) => item.key === `agent-session:${sessionId ?? ''}` && item.botChannelOf === botId,
    )

  return (
    <SidebarItemContextMenu
      menu={menu}
      teamId={teamId}
      onClose={() => setMenu(null)}
      canFavorite={favorite.canFavorite}
      favoriteMatch={favorite.favoriteMatch}
      toggleFavorite={favorite.toggleFavorite}
      archiveChat={archiveChat}
      {...menuProps}
      unlinkChat={unlinkChat}
      renameChat={onRename}
      editBot={(botId) => void openBotSettings(teamId, botId, onSelect, here(botId))}
    />
  )
}
