import { clsx } from 'clsx'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { AgentPanel } from '../../components/agent/AgentPanel'
import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { ChatSummaryPanel } from '../../components/agent/summary/ChatSummaryPanel'
import { ChatSummaryToggle } from '../../components/agent/summary/ChatSummaryToggle'
import { useSessionInputRequests } from '../../components/agent/summary/useSessionInputRequests'
import { SkeletonReveal } from '../../components/SkeletonReveal'
import { HeaderEdge } from '../../components/ui/header-edge'
import { useDetailSidebarTransition } from '../../hooks/useDetailSidebarTransition'
import { t } from '../../i18n'
import { setChatSummaryDocked } from '../../lib/chatSummaryPanel'

import { CORNER_TITLEBAR_CLASS, CornerSidebarToggle } from './CornerSidebarToggle'
import { useOwnPaneSummary } from './usePaneSummary'
import { usePaneId, useWorkspacePane, WorkspacePaneContext } from './WorkspacePaneContext'

import type { WorkspaceController } from './useWorkspaceController'
import type { UserInfo } from '../../types'
import type { AgentProvider } from '../../types/runtime'
import type { ComponentProps } from 'react'

/** The conversation in outline while the page slides in. */
function TaskSkeleton() {
  const bar = 'h-3 rounded bg-state-selected'

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-3 px-6 py-6">
      <div className={`${bar} ml-auto w-48`} />
      <div className={`${bar} w-full`} />
      <div className={`${bar} w-5/6`} />
      <div className={`${bar} w-2/3`} />
      <div className="mt-auto h-24 rounded-2xl border border-line-control/60" />
    </div>
  )
}

/** The temporary Task must not take over its underlying chat's summary state. */
export function BotTaskMode(props: ComponentProps<typeof BotTaskBody>) {
  const pane = useWorkspacePane()
  const scoped = useMemo(
    () => (pane ? { ...pane, paneId: `${pane.paneId}:bot-task` } : null),
    [pane],
  )

  return (
    <WorkspacePaneContext value={scoped}>
      <BotTaskBody {...props} />
    </WorkspacePaneContext>
  )
}

function BotTaskBody({
  ws,
  user,
  teamId,
  sessionId,
  onSessionChange,
  onBack,
}: {
  ws: WorkspaceController
  user: UserInfo
  teamId: string
  sessionId: string
  onSessionChange: (sessionId: string) => void
  onBack: () => void
}) {
  const pane = useWorkspacePane()
  const paneId = usePaneId()
  const { open: summaryOpen } = useOwnPaneSummary(sessionId)
  const inputQueue = useSessionInputRequests(sessionId, teamId)

  useEffect(() => setChatSummaryDocked(paneId, ws.dockOpen), [paneId, ws.dockOpen])
  const [title, setTitle] = useState('')
  const [provider, setProvider] = useState<AgentProvider | undefined>()
  const corner = useWorkspacePane()?.cornerPane ?? false
  const { contentOpen, open, panelRef, requestClose } = useDetailSidebarTransition(
    onBack,
    undefined,
    { closeOnEscape: false },
  )
  // The conversation's first render is most of the cost of opening, so it waits for the slide.
  const [settled, setSettled] = useState(false)

  if (contentOpen && !settled) setSettled(true)

  return (
    <section
      ref={panelRef}
      data-workspace-focus-surface="session"
      data-open={open ? 'true' : 'false'}
      className={`t-bot-task-mode workspace-content-surface absolute inset-0 z-20 flex min-h-0 min-w-0 flex-col overflow-hidden ${ws.dockOpen ? 'workspace-content-surface--leading' : ''}`}
    >
      <header
        className={clsx(
          'sheet-titlebar-row titlebar-drag flex flex-shrink-0 items-center gap-3 pl-3',
          corner && CORNER_TITLEBAR_CLASS,
          // The viewport-anchored dock toggle (see `.workspace-dock-toggle`) sits
          // over this header while the dock is closed, as over the Task chat's.
          ws.dockOpen ? 'pr-3' : 'pr-[var(--dock-toggle-pad)]',
        )}
      >
        <CornerSidebarToggle />
        <button
          type="button"
          onClick={requestClose}
          className="titlebar-no-drag flex h-7 flex-shrink-0 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-secondary hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-line-focus"
        >
          <ArrowLeft className="size-4" strokeWidth={1.7} />
          {t('Back to chat')}
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px] font-medium text-main">
          <AgentProviderIcon provider={provider} className="size-4 shrink-0" />
          <span className="truncate">{title || t('Task')}</span>
        </div>
        <ChatSummaryToggle
          active={pane?.active !== false}
          sessionId={sessionId}
          pendingCount={inputQueue.requests.length}
        />
      </header>
      <HeaderEdge className="relative flex min-h-0 flex-1">
        <SkeletonReveal
          ready={settled}
          skeleton={<TaskSkeleton />}
          className="flex min-h-0 flex-1 flex-col [&>*]:flex [&>*]:min-h-0 [&>*]:flex-1 [&>*]:flex-col"
        >
          <AgentPanel
            variant="page"
            open
            userName={user.name}
            teamId={teamId}
            sessionId={sessionId}
            isTeamAdmin={ws.currentTeam?.role === 'ADMINISTRATOR'}
            autoFocusComposer
            pendingLocate={ws.auditChatLocate}
            onLocateConsumed={() => ws.setAuditChatLocate(null)}
            // A new-Task prompt would move this panel off its Task, which closes it.
            pendingPrompt={ws.pendingChatPrompt?.newChat ? null : ws.pendingChatPrompt}
            onPromptConsumed={ws.consumeChatPrompt}
            onSessionChange={(nextId) => (nextId ? onSessionChange(nextId) : requestClose())}
            onOpenNuphosLink={ws.stableOpenNuphosLinkFromChat}
            onOpenAgentSettings={() => ws.openSettingsSection('workspace.computers')}
            onTitleChange={(nextTitle, reportedId, agentRuntime) => {
              if (reportedId !== sessionId) return
              setTitle(nextTitle)
              setProvider(agentRuntime)
            }}
          />
        </SkeletonReveal>
        <ChatSummaryPanel
          key={sessionId}
          open={summaryOpen}
          sessionId={sessionId}
          teamId={teamId}
          onOpenLink={ws.stableOpenSessionResource}
          onOpenSession={onSessionChange}
          onOpenRequest={(id, target) => {
            onSessionChange(id)
            ws.setAuditChatLocate(target ? { sessionId: id, target } : null)
          }}
          requests={inputQueue.requests}
          requestsLoaded={inputQueue.loaded}
          requestsFailed={inputQueue.failed}
        />
      </HeaderEdge>
    </section>
  )
}
