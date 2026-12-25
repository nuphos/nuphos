import clsx from 'clsx'

import { NewChatButton } from '../../components/sidebar/NewChatButton'
import { t } from '../../i18n'

import { CORNER_TITLEBAR_CLASS, CornerSidebarToggle } from './CornerSidebarToggle'
import { useWorkspacePane } from './WorkspacePaneContext'

export function WorkspaceBotsStart({
  teamId,
  onOpen,
  visible = true,
  loaded = true,
  firstBot = false,
}: {
  visible?: boolean
  /** Whether the team's Bots are listed yet: until then the intro can't say if it is the first. */
  loaded?: boolean
  firstBot?: boolean
  teamId: string
  onOpen: (sessionId: string) => void
}) {
  const corner = useWorkspacePane()?.cornerPane ?? false

  return (
    <main
      data-workspace-focus-surface="session"
      inert={!visible}
      aria-hidden={!visible}
      className={clsx(
        'workspace-content-surface min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
        visible ? 'flex' : 'hidden',
      )}
    >
      <div
        className={clsx(
          'workspace-agent-titlebar sheet-titlebar-row titlebar-drag flex shrink-0 items-center gap-2 pl-3 text-[13px] font-medium text-secondary',
          corner && CORNER_TITLEBAR_CLASS,
        )}
      >
        <CornerSidebarToggle />
        {t('New Bot')}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto [container-type:size]">
        <div className="flex min-h-full flex-col px-6 pb-8">
          <div className="mx-auto flex min-h-[50cqh] w-full max-w-[820px] flex-col justify-end pt-10">
            <NewChatButton
              firstBot={firstBot}
              visible={visible && loaded}
              teamId={teamId}
              onCreated={onOpen}
              empty
            />
          </div>
        </div>
      </div>
    </main>
  )
}
