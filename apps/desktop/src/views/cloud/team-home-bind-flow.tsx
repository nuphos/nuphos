import { forwardRef, useEffect, useImperativeHandle, useState } from 'react'

import { AddIntegrationModal } from '../AddIntegrationModal'
import { BindCanvaDialog } from '../BindCanvaDialog'
import { BindFigmaDialog } from '../BindFigmaDialog'
import { BindPlaudDialog } from '../BindPlaudDialog'
import { BindSupabaseDialog } from '../BindSupabaseDialog'
import { BindTrelloDialog } from '../BindTrelloDialog'
import { BindVercelDialog } from '../BindVercelDialog'
import { BindWhatsAppDialog } from '../BindWhatsAppDialog'
import { McpServerEditorDialog } from '../connector-info/McpServerEditorDialog'
import { useResetOnKey } from '../useResetOnKey'

import { isBindDialogKey } from './team-home-bind'
import { TeamHomeBindDialogs } from './team-home-dialogs'
import { useDialogsClosed } from './useDialogsClosed'

import type { BindMode } from './connector-actions'
import type { BindProvider } from './team-home-bind'
import type { FocusedConnector } from './team-home-dialogs'
import type { AddIntegrationKey } from '../AddIntegrationModal'

export type TeamHomeBindFlowHandle = {
  openIntegration: (key: AddIntegrationKey, mode?: BindMode) => void
}

export const TeamHomeBindFlow = forwardRef<
  TeamHomeBindFlowHandle,
  {
    teamId: string
    onOpenAgentChat?: (prompt: string) => void
    onOpenSettingsSection?: (section: string) => void
    onChanged: () => void
    onFocusConnector?: (detail: FocusedConnector) => void
    // Fires when the last open bind dialog closes, bound or not.
    onDialogsClosed?: () => void
    addIntegrationOpen?: boolean
    onAddIntegrationOpenChange?: (open: boolean) => void
    slackBindRequested?: boolean
    onSlackBindHandled?: () => void
  }
>(function TeamHomeBindFlow(
  {
    teamId,
    onOpenAgentChat,
    onChanged,
    onFocusConnector,
    onDialogsClosed,
    addIntegrationOpen,
    onAddIntegrationOpenChange,
    slackBindRequested = false,
    onSlackBindHandled,
  },
  ref,
) {
  const [bindProvider, setBindProvider] = useState<BindProvider | null>(null)
  const [bindGithubOpen, setBindGithubOpen] = useState(false)
  const [bindGitlabOpen, setBindGitlabOpen] = useState(false)
  const [bindLinearOpen, setBindLinearOpen] = useState(false)
  const [bindJiraOpen, setBindJiraOpen] = useState(false)
  const [bindAsanaOpen, setBindAsanaOpen] = useState(false)
  const [bindTrelloOpen, setBindTrelloOpen] = useState(false)
  const [bindFigmaOpen, setBindFigmaOpen] = useState(false)
  const [bindSupabaseOpen, setBindSupabaseOpen] = useState(false)
  const [bindVercelOpen, setBindVercelOpen] = useState(false)
  const [bindCanvaOpen, setBindCanvaOpen] = useState(false)
  const [bindSentryOpen, setBindSentryOpen] = useState(false)
  const [bindPosthogOpen, setBindPosthogOpen] = useState(false)
  const [bindPlaudOpen, setBindPlaudOpen] = useState(false)
  const [bindGrafanaOpen, setBindGrafanaOpen] = useState(false)
  const [bindSonarqubeOpen, setBindSonarqubeOpen] = useState(false)
  const [bindOnpremOpen, setBindOnpremOpen] = useState(false)
  const [bindDatabaseOpen, setBindDatabaseOpen] = useState(false)
  const [bindSlackOpen, setBindSlackOpen] = useState(slackBindRequested ?? false)
  const [bindDiscordOpen, setBindDiscordOpen] = useState(false)
  const [bindLarkOpen, setBindLarkOpen] = useState(false)
  const [bindWhatsAppOpen, setBindWhatsAppOpen] = useState(false)
  const [mcpEditorOpen, setMcpEditorOpen] = useState(false)
  const [bindMode, setBindMode] = useState<BindMode>('install')

  useDialogsClosed(
    [bindTrelloOpen, bindFigmaOpen, bindSupabaseOpen, bindVercelOpen, bindCanvaOpen],
    onDialogsClosed,
  )

  // Deep entry points (the sidebar Slack promo) request the Slack bind dialog
  // via a consumable flag: open once, then ack so a later remount stays shut.
  useResetOnKey(String(slackBindRequested ?? false), () => {
    if (slackBindRequested) setBindSlackOpen(true)
  })
  useEffect(() => {
    if (!slackBindRequested) return
    onSlackBindHandled?.()
  }, [slackBindRequested, onSlackBindHandled])
  // Linear/Jira/Asana/Slack arrive with the aggregated connectors bundle,
  // Linear/Jira/Trello/Slack arrive with the aggregated connectors bundle,
  // threaded from App like every other provider — no local fetches here.
  // The "Add integration" marketplace modal. Prefer the URL-driven prop when the
  // parent supplies it; otherwise keep purely local state.
  const [localAddOpen, setLocalAddOpen] = useState(false)
  const addOpen = addIntegrationOpen ?? localAddOpen
  const setAddOpen = onAddIntegrationOpenChange ?? setLocalAddOpen

  function handlePickIntegration(key: AddIntegrationKey, mode: BindMode = 'install') {
    setAddOpen(false)
    setBindMode(mode)
    if (!isBindDialogKey(key)) {
      setBindProvider(key)

      return
    }
    switch (key) {
      case 'github':
        setBindGithubOpen(true)
        break
      case 'gitlab':
        setBindGitlabOpen(true)
        break
      case 'linear':
        setBindLinearOpen(true)
        break
      case 'jira':
        setBindJiraOpen(true)
        break
      case 'sentry':
        setBindSentryOpen(true)
        break
      case 'posthog':
        setBindPosthogOpen(true)
        break
      case 'asana':
        setBindAsanaOpen(true)
        break
      case 'trello':
        setBindTrelloOpen(true)
        break
      case 'figma':
        setBindFigmaOpen(true)
        break
      case 'supabase':
        setBindSupabaseOpen(true)
        break
      case 'vercel':
        setBindVercelOpen(true)
        break
      case 'canva':
        setBindCanvaOpen(true)
        break
      case 'plaud':
        setBindPlaudOpen(true)
        break
      case 'monid':
        onFocusConnector?.({ provider: 'monid', connectorId: 'monid', name: 'Monid' })
        break
      case 'grafana':
        setBindGrafanaOpen(true)
        break
      case 'sonarqube':
        setBindSonarqubeOpen(true)
        break
      case 'onprem-k8s':
        setBindOnpremOpen(true)
        break
      case 'slack':
        setBindSlackOpen(true)
        break
      case 'discord':
        setBindDiscordOpen(true)
        break
      case 'lark':
        setBindLarkOpen(true)
        break
      case 'whatsapp':
        setBindWhatsAppOpen(true)
        break
      case 'mongodb':
        setBindDatabaseOpen(true)
        break
      case 'mcp':
        setMcpEditorOpen(true)
        break
    }
  }

  useImperativeHandle(ref, () => ({ openIntegration: handlePickIntegration }))

  return (
    <>
      <AddIntegrationModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onPick={(key) => handlePickIntegration(key)}
      />
      <TeamHomeBindDialogs
        teamId={teamId}
        onOpenAgentChat={onOpenAgentChat}
        onChanged={onChanged}
        onFocusConnector={onFocusConnector}
        onDialogsClosed={onDialogsClosed}
        bindProvider={bindProvider}
        setBindProvider={setBindProvider}
        bindGithubOpen={bindGithubOpen}
        setBindGithubOpen={setBindGithubOpen}
        bindGitlabOpen={bindGitlabOpen}
        setBindGitlabOpen={setBindGitlabOpen}
        bindLinearOpen={bindLinearOpen}
        setBindLinearOpen={setBindLinearOpen}
        bindJiraOpen={bindJiraOpen}
        setBindJiraOpen={setBindJiraOpen}
        bindAsanaOpen={bindAsanaOpen}
        setBindAsanaOpen={setBindAsanaOpen}
        bindSentryOpen={bindSentryOpen}
        setBindSentryOpen={setBindSentryOpen}
        bindPosthogOpen={bindPosthogOpen}
        setBindPosthogOpen={setBindPosthogOpen}
        bindGrafanaOpen={bindGrafanaOpen}
        setBindGrafanaOpen={setBindGrafanaOpen}
        bindSonarqubeOpen={bindSonarqubeOpen}
        setBindSonarqubeOpen={setBindSonarqubeOpen}
        bindOnpremOpen={bindOnpremOpen}
        setBindOnpremOpen={setBindOnpremOpen}
        bindDatabaseOpen={bindDatabaseOpen}
        setBindDatabaseOpen={setBindDatabaseOpen}
        bindSlackOpen={bindSlackOpen}
        setBindSlackOpen={setBindSlackOpen}
        bindDiscordOpen={bindDiscordOpen}
        setBindDiscordOpen={setBindDiscordOpen}
        bindLarkOpen={bindLarkOpen}
        setBindLarkOpen={setBindLarkOpen}
        bindMode={bindMode}
      />
      {bindWhatsAppOpen && (
        <BindWhatsAppDialog teamId={teamId} onClose={() => setBindWhatsAppOpen(false)} />
      )}
      <BindTrelloDialog
        open={bindTrelloOpen}
        teamId={teamId}
        onClose={() => setBindTrelloOpen(false)}
        onBound={() => {
          setBindTrelloOpen(false)
          onChanged()
        }}
      />
      <BindFigmaDialog
        open={bindFigmaOpen}
        teamId={teamId}
        onClose={() => setBindFigmaOpen(false)}
        onBound={() => {
          setBindFigmaOpen(false)
          onChanged()
        }}
      />
      <BindSupabaseDialog
        open={bindSupabaseOpen}
        teamId={teamId}
        onClose={() => setBindSupabaseOpen(false)}
        onBound={() => {
          setBindSupabaseOpen(false)
          onChanged()
        }}
      />
      <BindVercelDialog
        open={bindVercelOpen}
        teamId={teamId}
        onClose={() => setBindVercelOpen(false)}
        onBound={() => {
          setBindVercelOpen(false)
          onChanged()
        }}
      />
      <BindCanvaDialog
        open={bindCanvaOpen}
        teamId={teamId}
        onClose={() => setBindCanvaOpen(false)}
        onBound={() => {
          setBindCanvaOpen(false)
          onChanged()
        }}
      />
      <BindPlaudDialog
        open={bindPlaudOpen}
        teamId={teamId}
        onClose={() => {
          setBindPlaudOpen(false)
          onDialogsClosed?.()
        }}
        onBound={onChanged}
      />
      <McpServerEditorDialog
        teamId={teamId}
        target={mcpEditorOpen ? 'new' : null}
        onClose={() => {
          setMcpEditorOpen(false)
          onDialogsClosed?.()
        }}
        onSaved={onChanged}
      />
    </>
  )
})
