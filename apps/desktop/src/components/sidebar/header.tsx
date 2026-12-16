import clsx from 'clsx'
import {
  ChevronRight,
  LayoutDashboard,
  LogOut,
  Monitor,
  Settings,
  SlidersHorizontal,
  Users,
} from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { waitingAccounts } from '../../app/accounts'
import { signOutLocally } from '../../app/signOutLocally'
import { t } from '../../i18n'
import { Avatar } from '../Avatar'
import { SidebarSearchButton } from '../session-search/SidebarSearchButton'
import { Kbd } from '../ui/kbd'
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
} from '../ui/menu'
import { renderWorkspaceMenuOptions } from '../WorkspaceMenuOptions'
import { Tooltip } from '../ui/tooltip'
import { toast } from '../ui/toast'

import { SidebarAccountItems } from './account-items'
import { SidebarHistoryButtons } from './history-buttons'
import { SidebarToggleButton } from './nav-stack'
import { SidebarStatsButton } from './SidebarStatsButton'

import type { ChatLookup, HistoryTimeline } from './historyRows'
import type { SidebarStatsButtonProps } from './SidebarStatsButton'
import type { AccountSummary, UserInfo } from '../../types'
import type { BreadcrumbSegment } from '../Toolbar'

/**
 * The 44px strip at the top of the sidebar: the collapse toggle on the leading
 * edge, history buttons on the trailing one. Doubles as the window titlebar.
 */
export function SidebarHeaderBar({
  onToggleCollapse,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  history,
  chatOf,
  onSearch,
  stats,
}: {
  stats?: SidebarStatsButtonProps
  onToggleCollapse?: () => void
  canGoBack: boolean
  canGoForward: boolean
  onBack?: () => void
  onForward?: () => void
  history?: HistoryTimeline
  chatOf?: ChatLookup
  /** Opens ⌘K. */
  onSearch?: () => void
}) {
  return (
    <div className="titlebar-drag desk-titlebar-row flex-shrink-0 flex items-center justify-between px-3.5">
      {/* On macOS the leading padding clears the traffic lights; elsewhere
        (Windows/Linux) there are none, so the toggle sits flush left. */}
      <div className="titlebar-no-drag flex items-center titlebar-lead-pad">
        {onToggleCollapse && <SidebarToggleButton collapsed={false} onClick={onToggleCollapse} />}
        {onSearch && <SidebarSearchButton onSearch={onSearch} />}
        {stats && <SidebarStatsButton {...stats} />}
        {stats && (
          <Tooltip content={t('Boards')}>
            <button
              type="button"
              aria-label={t('Boards')}
              aria-pressed={stats.active === 'team.boards'}
              className="titlebar-no-drag flex size-8 items-center justify-center rounded-md text-tertiary hover:bg-[var(--sidebar-overlay-hover)] aria-pressed:bg-[var(--sidebar-overlay-active)]"
              onClick={() => stats.onSelect('team.boards')}
            >
              <LayoutDashboard className="size-[15px]" strokeWidth={1.5} />
            </button>
          </Tooltip>
        )}
      </div>
      <div className={stats ? '[&_button]:w-6' : undefined}>
        <SidebarHistoryButtons
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onBack={onBack}
          onForward={onForward}
          history={history}
          chatOf={chatOf}
        />
      </div>
    </div>
  )
}

export function SidebarUserEntry({
  user,
  onOpenUserSettings,
  onLogout,
  compact = false,
  teamSegment,
  ...teamActions
}: {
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
        <MenuSeparator />
        <SidebarAvatarTeamSection teamSegment={teamSegment} {...teamActions} />
        <SidebarAccountItems waiting={waiting} />
        <MenuSeparator />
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

export type TeamMenuActions = {
  teamLoading?: boolean
  onOpenComputers?: () => void
  onOpenTeamSettings?: () => void
  onOpenMyPreferences?: () => void
  onCreateTeam?: () => void
}

/** Stands in the team row while the team loads; it takes no input. */
function AvatarTeamSkeleton() {
  return (
    <div aria-busy="true" className="pointer-events-none animate-pulse">
      <div className="flex h-8 items-center gap-2.5 px-2">
        <div className="h-5 w-5 flex-shrink-0 rounded-md bg-state-selected" />
        <div className="h-3.5 w-28 rounded bg-state-selected" />
      </div>
      <div className="flex h-8 items-center gap-2.5 px-2">
        <div className="h-3.5 w-3.5 flex-shrink-0 rounded bg-state-selected" />
        <div className="h-3 w-36 rounded bg-state-selected" />
      </div>
    </div>
  )
}

/**
 * The Team section of the avatar menu: the current team (hover, arrow or tap
 * opens the flat switcher with create or join), then its entries
 * (computers, settings, preferences).
 */
function SidebarAvatarTeamSection({
  teamSegment,
  teamLoading,
  onOpenComputers,
  onOpenTeamSettings,
  onOpenMyPreferences,
  onCreateTeam,
}: { teamSegment?: BreadcrumbSegment } & TeamMenuActions) {
  const createItem = onCreateTeam && (
    <MenuItem icon={<Users className="h-3.5 w-3.5" />} onClick={() => onCreateTeam()}>
      {t('Create or join team')}
    </MenuItem>
  )

  if ((!teamSegment && teamLoading) || teamSegment?.loading)
    return (
      <>
        <AvatarTeamSkeleton />
        <MenuSeparator />
      </>
    )
  if (!teamSegment && !onCreateTeam) return null
  if (!teamSegment)
    return (
      <>
        {createItem}
        <MenuSeparator />
      </>
    )

  const hasOptions = Boolean(teamSegment.options && teamSegment.options.length > 0)

  return (
    <>
      <MenuSubmenu>
        <MenuSubmenuTrigger
          icon={
            <span className="flex items-center [&>*]:!h-5 [&>*]:!w-5 [&>svg]:!h-5 [&>svg]:!w-5">
              {teamSegment.icon}
            </span>
          }
          chevron={<ChevronRight className="w-3 h-3" />}
          disabled={!hasOptions}
        >
          <span className="truncate font-medium">{teamSegment.label}</span>
        </MenuSubmenuTrigger>
        <MenuContent align="start" className="w-[260px]">
          {renderWorkspaceMenuOptions(teamSegment.options ?? [])}
          {createItem && (
            <>
              <MenuSeparator />
              {createItem}
            </>
          )}
        </MenuContent>
      </MenuSubmenu>
      {onOpenComputers && (
        <MenuItem
          icon={<Monitor className="h-3.5 w-3.5" />}
          hint={<Kbd combo="mod+shift+e" />}
          onClick={() => onOpenComputers()}
        >
          {t('Computers & runtimes')}
        </MenuItem>
      )}
      {onOpenTeamSettings && (
        <MenuItem
          icon={<Settings className="h-3.5 w-3.5" />}
          hint={<Kbd combo="mod+shift+," />}
          onClick={() => onOpenTeamSettings()}
        >
          {t('Team settings')}
        </MenuItem>
      )}
      {onOpenMyPreferences && (
        <MenuItem
          icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
          onClick={() => onOpenMyPreferences()}
        >
          {t('My preferences')}
        </MenuItem>
      )}
      <MenuSeparator />
    </>
  )
}
