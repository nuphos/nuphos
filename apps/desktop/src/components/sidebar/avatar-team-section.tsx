import { ChevronRight, Monitor, Settings, SlidersHorizontal, Users } from 'lucide-react'

import { t } from '../../i18n'
import { Kbd } from '../ui/kbd'
import {
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
} from '../ui/menu'
import { renderWorkspaceMenuOptions } from '../WorkspaceMenuOptions'

import type { BreadcrumbSegment } from '../Toolbar'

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
export function SidebarAvatarTeamSection({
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
