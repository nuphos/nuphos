import { useEffect, useRef, useState } from 'react'

import { HeaderEdge } from '../components/ui/header-edge'
import { isImeEscape } from '../lib/imeEscape'

import { ArchivedChatsSection } from './settings/ArchivedChatsSection'
import { BillingSection } from './settings/BillingSection'
import { ComputersSection } from './settings/ComputersSection'
import { AuditSection, MembersSection } from './settings/personalSections'
import { settingsLanding, settingsNavGroups, settingsScopeOf } from './settings/settingsNav'
import { SettingsNav } from './settings/SettingsNavPanel'
import { SettingsSectionBody } from './settings/SettingsSectionBody'
import { MemoriesSection, NoTeam, SkillsSection } from './settings/TeamPageSections'

import type { JournalChatTarget } from '../lib/journalEvent'
import type { AtlasTeam, UserInfo } from '../types'
import type { ReactNode } from 'react'

type Props = {
  onClose: () => void
  team: AtlasTeam | undefined
  user: UserInfo
  onUserUpdated: (user: UserInfo) => void
  onTeamUpdated: (team: AtlasTeam) => void
  /** The team was deleted (owner) or left (member); the caller drops scope off it. */
  onTeamRemoved: (teamId: string) => void
  onSignOut: () => void
  onOpenConversation?: (sessionId: string) => void
  /** Open a fresh agent chat with a prompt (closes Settings first). */
  onOpenAgentChat?: (prompt: string, options?: { send?: boolean }) => void
  /** Open an audit conversation in the read-only viewer (closes Settings first). */
  onOpenAuditConversation?: (sessionId: string, locate?: JournalChatTarget) => void
  /** Section to land on; its prefix also picks User settings vs Team settings. */
  initialSection?: string
  /** Search the landing section starts with (a skill deep link names its skill). */
  initialFilter?: string
}

/**
 * Full-screen settings overlay. Rendered only while open (mounted fresh each
 * time) so the active tab/section always reset to their defaults — no effect
 * needed to reconcile state on open.
 */
export function SettingsPage({
  onClose,
  team,
  user,
  onTeamUpdated,
  onTeamRemoved,
  onSignOut,
  onUserUpdated,
  onOpenConversation,
  onOpenAgentChat,
  onOpenAuditConversation,
  initialSection,
  initialFilter,
}: Props) {
  const [landing, setLanding] = useState(() => settingsLanding(initialSection))
  const { section, instructionsScope } = landing
  const [pointAndAsk, setPointAndAsk] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.api.pointState().then(
      (state) => setPointAndAsk(state.supported),
      () => {
        // Left out.
      },
    )
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || isImeEscape(e) || e.defaultPrevented) return
      // A side panel open in a section closes on this Escape; Settings stays.
      const panel = root.current?.querySelector(
        '.t-detail-sidebar-frame, .t-agent-panel:not([inert])',
      )

      if (!panel) onClose()
    }
    window.addEventListener('keydown', onKeyDown)

    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const openAuditConversation = onOpenAuditConversation
    ? (sessionId: string, locate?: JournalChatTarget) => {
        onClose()
        onOpenAuditConversation(sessionId, locate)
      }
    : undefined
  const pageProps = { teamId: team?.id, currentUserId: user.id, onOpenAgentChat }
  const fullHeightSections: Partial<Record<string, ReactNode>> = {
    'workspace.computers': <ComputersSection team={team} />,
    'workspace.members': <MembersSection teamId={team?.id} currentUserId={user.id} />,
    'workspace.billing': team ? (
      <BillingSection teamId={team.id} isAdmin={team.role === 'ADMINISTRATOR'} />
    ) : (
      <NoTeam />
    ),
    'workspace.skills': (
      <SkillsSection key={initialFilter} {...pageProps} initialFilter={initialFilter} />
    ),
    'workspace.memories': <MemoriesSection {...pageProps} />,
    'workspace.audit': (
      <AuditSection teamId={team?.id} onOpenConversation={openAuditConversation} />
    ),
    'workspace.archived': (
      <ArchivedChatsSection
        teamId={team?.id}
        onOpenConversation={(sessionId) => onOpenConversation?.(sessionId)}
      />
    ),
  }
  const fullHeightSection = fullHeightSections[section]
  const scope = settingsScopeOf(section)
  const navGroups = settingsNavGroups(scope, pointAndAsk)

  return (
    <div ref={root} className="fixed inset-0 z-50 flex flex-col content-canvas text-main">
      {/* Match the titlebar row the operation pages sit under, so the settings
          content starts at the same vertical offset. */}
      <div className="titlebar-drag desk-titlebar-row flex-shrink-0" />

      <div className="flex min-h-0 flex-1">
        <SettingsNav
          groups={navGroups}
          section={section}
          onSelect={(next) => setLanding(settingsLanding(next))}
          onBack={onClose}
        />

        <main className="flex flex-1 min-h-0 min-w-0 flex-col">
          {/* The settings page is one sheet, starting under the title-bar row. */}
          <div className="workspace-content-surface !mt-0 flex flex-1 min-h-0 flex-col overflow-hidden">
            {fullHeightSection ?? (
              <HeaderEdge className="flex-1 overflow-y-auto scrollbar-thin">
                <div className="max-w-[640px] mx-auto py-10 px-8">
                  <SettingsSectionBody
                    section={section}
                    team={team}
                    user={user}
                    onUserUpdated={onUserUpdated}
                    onTeamUpdated={onTeamUpdated}
                    onTeamRemoved={onTeamRemoved}
                    onSignOut={onSignOut}
                    onOpenConversation={onOpenConversation}
                    instructionsScope={instructionsScope}
                  />
                </div>
              </HeaderEdge>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
