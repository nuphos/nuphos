import clsx from 'clsx'
import { ChartNoAxesColumn, LogOut, PanelLeft, Settings, Users } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { waitingAccounts } from '../../app/accounts'
import { signOutLocally } from '../../app/signOutLocally'
import { t } from '../../i18n'
import { Avatar } from '../Avatar'
import { Kbd } from '../ui/kbd'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu'
import { toast } from '../ui/toast'

import { SidebarAccountItems } from './account-items'
import { SidebarAvatarTeamSection } from './avatar-team-section'
import { usePublishSidebarHeaderControls } from './collapsed-header-store'
import { SidebarHeaderTools } from './header-tools'

import type { TeamMenuActions } from './avatar-team-section'
import type { SidebarHeaderControls } from './collapsed-header-store'
import type { AccountSummary, UserInfo } from '../../types'
import type { BreadcrumbSegment } from '../Toolbar'
import type { ReactNode } from 'react'

/**
 * The 44px strip at the top of the sidebar: Search and Boards on the leading
 * edge, "+" on the trailing one. Doubles as the window titlebar. Collapsed, it
 * goes with the sidebar and hands Search and Boards to the titlebar instead
 * (see CollapsedSidebarControls); only "+" stays, for the peeking card.
 */
export function SidebarHeader({
  collapsed,
  add,
  ...controls
}: SidebarHeaderControls & { collapsed: boolean; add?: ReactNode }) {
  usePublishSidebarHeaderControls(collapsed, controls)

  return (
    <div
      className={clsx(
        'flex flex-shrink-0 items-center pr-2',
        collapsed ? 'pt-1.5' : 'titlebar-drag desk-titlebar-row pl-3.5',
      )}
    >
      {/* On macOS the leading padding clears the traffic lights; elsewhere
        (Windows/Linux) there are none, so Search sits flush left. */}
      {!collapsed && (
        <div className="titlebar-no-drag flex items-center titlebar-lead-pad">
          <SidebarHeaderTools {...controls} />
        </div>
      )}
      {add}
    </div>
  )
}

export function SidebarUserEntry({
  user,
  onOpenUserSettings,
  onLogout,
  compact = false,
  teamSegment,
  onHideSidebar,
  onOpenStats,
  ...teamActions
}: {
  onHideSidebar?: () => void
  onOpenStats?: () => void
  compact?: boolean
  user: UserInfo
  onOpenUserSettings?: () => void
  onLogout: () => void
  teamSegment?: BreadcrumbSegment
} & TeamMenuActions) {
  const name = user.name || user.username || user.email
  const [waiting, setWaiting] = useState<AccountSummary[]>([])

  return (
    <Menu
      onOpenChange={(open) => {
        if (open) teamSegment?.onExpand?.()
        if (open)
          api
            .authListAccounts()
            .then((accounts) => setWaiting(waitingAccounts(accounts)))
            .catch(() => {})
      }}
    >
      <MenuTrigger
        aria-label={name}
        data-testid="avatar-menu"
        title={compact ? name : undefined}
        className={clsx(
          'titlebar-no-drag flex items-center text-main outline-none transition-colors hover:bg-[var(--sidebar-overlay-hover)] focus-visible:bg-[var(--sidebar-overlay-focus)] data-[popup-open]:bg-[var(--sidebar-overlay-active)]',
          compact
            ? 'size-8 shrink-0 justify-center rounded-full'
            : 'min-w-0 flex-1 h-9 gap-2.5 px-2 rounded-lg text-[13.5px]',
        )}
      >
        <Avatar
          src={user.avatarURL}
          name={name}
          size={compact ? 28 : 22}
          className="rounded-full !shadow-none flex-shrink-0"
        />
        {!compact && <span className="truncate font-medium">{name}</span>}
      </MenuTrigger>
      <MenuContent side="top" align="start" sideOffset={8} className="w-[260px] !rounded-xl !p-1.5">
        <div className="flex items-center gap-2.5 px-2 pb-2.5 pt-1.5">
          <Avatar
            src={user.avatarURL}
            name={name}
            size={28}
            className="rounded-full !shadow-none flex-shrink-0"
          />
          <div className="min-w-0">
            <div className="truncate text-[13.5px] font-medium text-main">{name}</div>
            {user.email && <div className="truncate text-[12px] text-tertiary">{user.email}</div>}
          </div>
        </div>
        <div aria-hidden className="h-2" />
        <SidebarAvatarTeamSection teamSegment={teamSegment} {...teamActions} />
        <SidebarAccountItems waiting={waiting} />
        <div aria-hidden className="h-2" />
        {onHideSidebar && (
          <MenuItem
            icon={<PanelLeft className="h-3.5 w-3.5" />}
            hint={<Kbd combo="mod+b" />}
            onClick={onHideSidebar}
          >
            {t('Hide sidebar')}
          </MenuItem>
        )}
        {onOpenStats && (
          <MenuItem icon={<ChartNoAxesColumn className="h-3.5 w-3.5" />} onClick={onOpenStats}>
            {t('Stats')}
          </MenuItem>
        )}
        {onOpenUserSettings && (
          <MenuItem
            icon={<Settings className="h-3.5 w-3.5" />}
            hint={<Kbd combo="mod+," />}
            onClick={() => onOpenUserSettings()}
          >
            {t('Settings')}
          </MenuItem>
        )}
        <MenuItem icon={<LogOut className="h-3.5 w-3.5" />} onClick={() => onLogout()}>
          {t('Log out')}
        </MenuItem>
        {waiting.length > 0 && (
          <MenuItem
            icon={<Users className="h-3.5 w-3.5" />}
            onClick={() => {
              const undo = signOutLocally()

              // Said, not downgraded to signing out of this account alone; and
              // this window's drafts come back, since every account stays.
              void api.authSignOutAllAccounts().catch((e: unknown) => {
                undo(user)
                toast.apiError(t('Could not log out'), e)
              })
            }}
          >
            {t('Log out of all accounts')}
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  )
}
