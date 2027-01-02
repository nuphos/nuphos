import clsx from 'clsx'
import { FolderPlus, Plus, SquarePen } from 'lucide-react'

import { api } from '../../api'
import { t } from '../../i18n'
import { addProject } from '../../lib/taskProjects'
import { Kbd } from '../ui/kbd'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu'
import { toast } from '../ui/toast'

import { NewChatButton } from './NewChatButton'
import { addTriggerClass } from './project-actions'

import type { SidebarPage } from './swipe-gesture'

/** The header's "+": what it adds follows the page. The Inbox has nothing to add. */
export function SidebarAddButton({
  page,
  teamId,
  onSelect,
}: {
  page: SidebarPage
  teamId: string
  onSelect: (key: string) => void
}) {
  const addFolder = () => {
    api.selectLocalFolder().then(
      (paths) => {
        for (const path of paths) addProject(teamId, path)
      },
      (err: unknown) => toast.apiError(t('Could not open folder picker'), err),
    )
  }

  return (
    <div className="ml-auto flex">
      {/* Stays mounted on the other pages, so an open New Bot form survives a page switch. */}
      <div className={clsx(page !== 0 && 'hidden')}>
        <NewChatButton
          teamId={teamId}
          onCreated={(sessionId) => onSelect(`agent-session:${sessionId}`)}
        />
      </div>
      {page === 1 && (
        <Menu>
          <MenuTrigger aria-label={t('New')} title={t('New')} className={addTriggerClass}>
            <Plus className="size-4" strokeWidth={1.8} />
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem
              icon={<SquarePen className="size-3.5" />}
              hint={<Kbd combo="mod+n" />}
              onClick={() => onSelect('team.agent')}
            >
              {t('New task')}
            </MenuItem>
            <MenuItem icon={<FolderPlus className="size-3.5" />} onClick={addFolder}>
              {t('Add project')}
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
    </div>
  )
}
