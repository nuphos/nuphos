import clsx from 'clsx'
import { memo, useState } from 'react'

import { RenameConversationDialog } from '../agent/panel/ConversationTitleEditor'
import { openBotChannel } from '../channels/botChannel'
import { SIDEBAR_PANEL_PADDING_CLASS } from '../SidebarNavItem'

import { isChatSection, withChatSections, withSectionActions } from './chat-sections'
import { SidebarHeader } from './header'
import { SidebarItemContextMenu } from './item-context-menu'
import { SidebarBackControl, SidebarNavStack } from './nav-stack'
import { useOpenChatPage } from './open-chat-page'
import { SidebarIdentitySelector } from './parts'
import { useRowConfirms } from './row-confirms'
import { chatSectionActions, useProjectRows } from './section-actions'
import { SidebarSectionList } from './sections-list'
import { teamSections } from './sections-services'
import { SidebarFooter } from './SidebarFooter'
import { SidebarTeamPages } from './SidebarTeamPages'
import { settingsBackTarget } from './types'
import { useChatNavKeys } from './use-chat-nav-keys'
import { useSidebarChrome } from './use-sidebar-chrome'
import { useSidebarChats, useSidebarCrdSections } from './use-sidebar-data'
import { useSidebarFavorites } from './use-sidebar-favorites'
import { useSidebarMode } from './useSidebarMode'
import { sectionsFor, sidebarView } from './view'

import type { ItemMenuRequest, SidebarProps } from './types'

export const Sidebar = memo(function Sidebar({
  scope,
  active,
  agentSessionId = null,
  chatShown = true,
  onChatArchived,
  currentHref = null,
  onSelect,
  onOpenPath,
  onOpenKey,
  scopeChipForPath,
  kubeconfigContext = null,
  user,
  onLogout,
  grafanaInstance,
  teamSegment,
  identitySegment,
  repositoryNav,
  canGoBack = false,
  canGoForward = false,
  history,
  onBack,
  onForward,
  onSidebarBack,
  hierarchy,
  onOpenComputers,
  onOpenSettings,
  onOpenMyPreferences,
  onOpenUserSettings,
  onOpenShortcutsHelp,
  onSearch,
  onCreateTeam,
  pendingInvitations = [],
  onAcceptInvitation,
  onRejectInvitation,
  rootIntegrations,
  rootIntegrationsLoading = false,
  connectorsOpen = false,
  collapsed = false,
  onToggleCollapse,
  dynamicNavigation = false,
  chatNavKeysLive = false,
}: SidebarProps) {
  const [renameTarget, setRenameTarget] = useState<{
    sessionId: string
    title: string
  } | null>(null)
  const [sidebarPage, changeSidebarPage] = useSidebarMode(scope.teamId, agentSessionId)
  const teamId = scope.teamId
  const chrome = useSidebarChrome({ teamId, collapsed })
  const { width, dragging, setDragging, peek, setPeek } = chrome
  const { agentSessions, chatItems, newChatActive, archiveChat, unlinkChat, archivingIds } =
    useSidebarChats({
      teamId,
      agentSessionId,
      chatShown,
      onArchived: onChatArchived,
      onBotArchiveSelect: chatShown && sidebarPage === 0 ? onSelect : undefined,
    })
  const teamScope = { kind: 'team' as const, teamId }
  const navigationScope = dynamicNavigation ? scope : teamScope
  const customResourceTypeSections = useSidebarCrdSections({
    scope: navigationScope,
    kubeconfigContext: dynamicNavigation ? kubeconfigContext : null,
    active,
  })
  const sections = dynamicNavigation
    ? sectionsFor(
        scope,
        active,
        grafanaInstance,
        repositoryNav,
        rootIntegrations,
        rootIntegrationsLoading,
        chatItems,
        customResourceTypeSections,
      )
    : teamSections(rootIntegrations, rootIntegrationsLoading, chatItems)
  const view = dynamicNavigation
    ? sidebarView(scope, active, grafanaInstance, repositoryNav)
    : { key: `team:${teamId}`, level: 0 }
  const teamView = view.level === 0
  const settingsBack = dynamicNavigation ? settingsBackTarget(scope, active) : null
  const { favoriteMatch, canFavorite, toggleFavorite, favoriteItems, botPins } =
    useSidebarFavorites({
      userId: user?.id ?? '',
      teamId,
      teamView,
      sections,
      currentHref,
      scopeChipForPath,
      onOpenPath,
      onOpenKey,
    })
  const [itemMenu, setItemMenu] = useState<ItemMenuRequest | null>(null)
  const unlistedPage = useOpenChatPage(agentSessions, teamId, agentSessionId)
  const confirms = useRowConfirms(teamId, archiveChat)
  const projects = useProjectRows(teamId, onSelect, chrome.toggleGroup)
  const openBot = (botId: string) => openBotChannel(teamId, botId, onSelect)
  const renderSections = withChatSections(sections, openBot, projects.rows)

  if (dynamicNavigation && teamView && favoriteItems.length > 0) {
    renderSections.splice(1, 0, { title: 'Favorites', items: favoriteItems })
  }
  const sidebarSections = withSectionActions(
    dynamicNavigation
      ? renderSections
      : renderSections.filter((section, index) => index === 0 || isChatSection(section)),
    chatSectionActions(teamId, onSelect),
  )

  useChatNavKeys(
    teamView
      ? sidebarSections.filter(
          (section) =>
            sidebarPage !== 2 && section.title === (sidebarPage === 0 ? 'Channels' : 'Tasks'),
        )
      : sidebarSections,
    chrome.isGroupCollapsed,
    onSelect,
    chatNavKeysLive,
  )
  const listProps = {
    scope: teamScope,
    active,
    teamView,
    newChatActive,
    archivingIds,
    isGroupCollapsed: chrome.isGroupCollapsed,
    toggleGroup: chrome.toggleGroup,
    favoriteMatch,
    canFavorite,
    toggleFavorite,
    botPins,
    onItemMenu: setItemMenu,
    onSelect: projects.select,
    onOpenKey,
  }
  const showSidebar = !collapsed || peek

  return (
    <>
      <div
        aria-hidden
        className={clsx('flex-shrink-0', !dragging && 't-resize')}
        style={{ width: collapsed ? 0 : width }}
      />
      {/* One leave for the edge strip and the card, so passing between them keeps the peek. */}
      <div className="contents" onMouseLeave={collapsed ? () => setPeek(false) : undefined}>
        {/* Below the titlebar, so heading for the traffic lights or the expand toggle doesn't peek. */}
        {collapsed && (
          <div
            className="absolute left-0 top-[55px] bottom-0 z-30 w-2.5"
            onMouseEnter={() => setPeek(true)}
          />
        )}
        <aside
          style={{
            width,
            // Clear of the card's inset and shadow, so none of it shows at the window's edge.
            transform: showSidebar ? 'translateX(0)' : 'translateX(calc(-100% - 3rem))',
          }}
          data-focus-region={showSidebar ? 'sidebar' : undefined}
          className={clsx(
            'sidebar-surface absolute z-40 flex flex-col overflow-hidden',
            'transition-transform duration-[340ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
            showSidebar ? 'pointer-events-auto' : 'pointer-events-none',
            // Collapsed, it peeks as a card under the titlebar, which keeps its own controls.
            collapsed ? 'is-floating left-2 top-[55px] bottom-2' : 'left-0 top-0 bottom-0',
          )}
        >
          {!collapsed && (
            <div
              onMouseDown={() => setDragging(true)}
              className={clsx(
                'absolute right-0 top-[55px] bottom-3 w-0.5 cursor-col-resize z-10',
                dragging ? 'bg-action-primary/30' : 'hover:bg-state-hover',
              )}
            />
          )}
          <SidebarHeader
            collapsed={collapsed}
            stats={{ teamId: scope.teamId, active, agentSessionId, onSelect }}
            onToggleCollapse={onToggleCollapse}
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            onBack={onBack}
            onForward={onForward}
            history={history}
            chatOf={(id) => agentSessions.find((chat) => chat.sessionId === id)}
            onSearch={onSearch}
          />
          {teamView ? (
            <SidebarTeamPages
              openSessionId={chatShown ? agentSessionId : null}
              unlistedPage={unlistedPage}
              page={sidebarPage}
              onPage={changeSidebarPage}
              sections={sidebarSections}
              listProps={listProps}
              onScroll={chrome.handleNavScroll}
            />
          ) : (
            <nav
              onScroll={chrome.handleNavScroll}
              className={clsx(
                SIDEBAR_PANEL_PADDING_CLASS,
                'flex-1 overflow-x-hidden overflow-y-auto scrollbar-thin scrollbar-overlay',
              )}
            >
              <SidebarNavStack viewKey={view.key} level={view.level}>
                {dynamicNavigation && !settingsBack && onSidebarBack && (
                  <SidebarBackControl hierarchy={hierarchy} onBack={() => onSidebarBack()} />
                )}
                <SidebarSectionList {...listProps} sections={sidebarSections} />
              </SidebarNavStack>
            </nav>
          )}
          {dynamicNavigation &&
            identitySegment &&
            (scope.kind === 'aws-account' || scope.kind === 'gcp-project') && (
              <div className="px-3.5 pt-2.5 pb-3.5 titlebar-no-drag">
                <SidebarIdentitySelector scope={scope} segment={identitySegment} />
              </div>
            )}
          <SidebarFooter
            connectorsOpen={connectorsOpen}
            onSelect={onSelect}
            {...{
              user,
              onOpenUserSettings,
              onLogout,
              pendingInvitations,
              onAcceptInvitation,
              onRejectInvitation,
              onOpenShortcutsHelp,
              teamSegment,
              onCreateTeam,
            }}
            onOpenComputers={onOpenComputers}
            onOpenTeamSettings={onOpenSettings}
            onOpenMyPreferences={onOpenMyPreferences}
          />
        </aside>
      </div>
      {renameTarget && (
        <RenameConversationDialog
          key={renameTarget.sessionId}
          {...renameTarget}
          teamId={teamId}
          onClose={() => setRenameTarget(null)}
        />
      )}
      {confirms.dialogs}
      {itemMenu && (
        <SidebarItemContextMenu
          menu={itemMenu}
          teamId={teamId}
          onClose={() => setItemMenu(null)}
          canFavorite={canFavorite}
          favoriteMatch={favoriteMatch}
          toggleFavorite={toggleFavorite}
          archiveChat={archiveChat}
          {...confirms.menuProps}
          unlinkChat={unlinkChat}
          renameChat={(sessionId, title) => setRenameTarget({ sessionId, title })}
        />
      )}
    </>
  )
})
