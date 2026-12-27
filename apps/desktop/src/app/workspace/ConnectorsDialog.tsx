import { ArrowLeft } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { Modal } from '../../components/Modal'
import { t } from '../../i18n'
import { ConnectorHeaderContext } from '../../views/cloud/connector-header'
import { ManagedConnectorInfoView } from '../../views/connector-info/ManagedConnectorDetail'
import { ConnectorInfoView } from '../../views/ConnectorInfoView'
import {
  connectorInfoActions,
  connectorInfoAttention,
  connectorInfoDisconnectAction,
} from '../scopeContent/connectorInfoActions'

import { ConnectorsList } from './ConnectorsDialogList'
import { connectorsDialogFor } from './store/connectorsDialog'
import { useMainPageConnectorInfo } from './useMainPageConnectorInfo'

import type { ConnectorsDialogState } from './store/connectorsDialog'
import type { WorkspaceController } from './useWorkspaceController'
import type { ConnectorDetailRef } from '../../lib/appRoutes'
import type { PersonalCredentialProvider, UserInfo } from '../../types'
import type { ConnectorHeader } from '../../views/cloud/connector-header'
import type { ConnectorInfoContext } from '../scopeContent/connectorInfoActions'

/**
 * Connectors, as a dialog over whatever the pane shows: the list, or one
 * connector's detail after Manage, with a back arrow to the list. Escape, the
 * close button or a click outside close it and leave the page where it was.
 */
export function ConnectorsDialog({ ws, user }: { ws: WorkspaceController; user: UserInfo }) {
  const teamId = ws.scope?.teamId

  return teamId ? <TeamConnectorsDialog ws={ws} user={user} teamId={teamId} /> : null
}

function TeamConnectorsDialog({
  ws,
  user,
  teamId,
}: {
  ws: WorkspaceController
  user: UserInfo
  teamId: string
}) {
  const { connectorsDialog, workspaceActions, workspaceStore } = ws
  const open = connectorsDialog !== null
  const [catalogHeader, setCatalogHeader] = useState<ConnectorHeader | null>(null)
  // The last open state keeps the panel's content on screen while it closes.
  const [shown, setShown] = useState<ConnectorsDialogState>(
    () => connectorsDialog ?? connectorsDialogFor(),
  )
  const [filter, setFilter] = useState('')
  const [wasOpen, setWasOpen] = useState(open)

  if (connectorsDialog && connectorsDialog !== shown) setShown(connectorsDialog)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setFilter('')
  }

  const close = useCallback(() => workspaceActions.setConnectorsDialog(null), [workspaceActions])
  const updateDialog = useCallback(
    (patch: Partial<ConnectorsDialogState>) => {
      const current = workspaceStore.getState().connectorsDialog

      if (current) workspaceActions.setConnectorsDialog({ ...current, ...patch })
    },
    [workspaceActions, workspaceStore],
  )
  const setDetail = useCallback(
    (detail: ConnectorDetailRef | null) => updateDialog({ detail, personalProvider: null }),
    [updateDialog],
  )
  const info = useMainPageConnectorInfo(ws, teamId, close)
  const { openSettingsSection, stableOpenAgentChatWithPrompt, refreshConnectors } = ws

  useEffect(() => {
    if (open) refreshConnectors()
  }, [open, refreshConnectors])
  // Settings and a new chat both open behind the dialog; close it to show them.
  const onOpenSettingsSection = (section: string) => {
    close()
    openSettingsSection(section)
  }
  const onOpenAgentChat = (prompt: string, options?: { send?: boolean }) => {
    close()
    stableOpenAgentChatWithPrompt(prompt, options)
  }
  const { detail } = shown
  const infoContext: ConnectorInfoContext = {
    ...info,
    connectorDetail: detail,
    onAccountsChanged: refreshConnectors,
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={detail?.name ?? catalogHeader?.title ?? t('Connectors')}
      width={920}
      fillHeight
      focusFirstControl={false}
      headerInset="wide"
      titleHidden
      headerDivider="scroll"
      scrollResetKey={detail ? JSON.stringify(detail) : (catalogHeader?.title ?? t('Connectors'))}
      headerLeading={
        detail || catalogHeader?.back ? (
          <button
            type="button"
            aria-label={t('Back')}
            onClick={() => (detail ? setDetail(null) : catalogHeader?.back?.())}
            className="relative top-0.5 -ml-2 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-tertiary transition-colors hover:bg-state-hover hover:text-main"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        ) : undefined
      }
    >
      <ConnectorHeaderContext.Provider value={setCatalogHeader}>
        {detail ? (
          <ConnectorDetail
            ws={ws}
            user={user}
            info={infoContext}
            detail={detail}
            onDetailChange={setDetail}
            onOpenPersonalConnector={(personalProvider) =>
              updateDialog({ detail: null, personalProvider })
            }
            onOpenAgentChat={onOpenAgentChat}
            onOpenSettingsSection={onOpenSettingsSection}
          />
        ) : (
          <ConnectorsList
            ws={ws}
            info={infoContext}
            filter={filter}
            onFilterChange={setFilter}
            initialPersonalProvider={shown.personalProvider}
            addIntegrationOpen={shown.addIntegrationOpen}
            onAddIntegrationOpenChange={(addIntegrationOpen) =>
              updateDialog({ addIntegrationOpen })
            }
            slackBindRequested={open && ws.slackBindRequested}
            onOpenAgentChat={onOpenAgentChat}
            onOpenSettingsSection={onOpenSettingsSection}
            onOpenConnectorInfo={setDetail}
          />
        )}
      </ConnectorHeaderContext.Provider>
    </Modal>
  )
}

function ConnectorDetail({
  ws,
  user,
  info,
  detail,
  onDetailChange,
  onOpenPersonalConnector,
  onOpenAgentChat,
  onOpenSettingsSection,
}: {
  ws: WorkspaceController
  user: UserInfo
  info: ConnectorInfoContext
  detail: ConnectorDetailRef
  onDetailChange: (detail: ConnectorDetailRef | null) => void
  onOpenPersonalConnector: (provider: PersonalCredentialProvider) => void
  onOpenAgentChat: (prompt: string, options?: { send?: boolean }) => void
  onOpenSettingsSection: (section: string) => void
}) {
  if (detail.provider === 'monid' || detail.provider === 'google-meet') {
    return (
      <ManagedConnectorInfoView
        teamId={info.scope.teamId}
        currentUserId={user.id}
        provider={detail.provider}
        connector={info.accounts?.managedConnectors?.find((i) => i.id === detail.provider)}
        ownIntegrations={info.accounts?.monid ?? []}
        onExit={() => onDetailChange(null)}
        onConnectionsChanged={ws.refreshConnectors}
        onOpenPersonalConnector={onOpenPersonalConnector}
        onOpenSettingsSection={onOpenSettingsSection}
      />
    )
  }

  return (
    <ConnectorInfoView
      teamId={info.scope.teamId}
      currentUserId={user.id}
      provider={detail.provider}
      connectorId={detail.connectorId}
      refreshKey={ws.connectorsRefreshKey}
      inAppActionsForConnection={(id) => connectorInfoActions(info, id)}
      disconnectActionForConnection={(id) => connectorInfoDisconnectAction(info, id)}
      onpremCluster={(id) => info.accounts?.onprem.find((cluster) => cluster.id === id)}
      attentionForConnection={(id) => connectorInfoAttention(info, id)}
      onExit={() => onDetailChange(null)}
      onConnectionsChanged={ws.refreshConnectors}
      onOpenAgentChat={onOpenAgentChat}
      onOpenSettingsSection={onOpenSettingsSection}
      onNameResolved={(name) =>
        name === detail.name ? undefined : onDetailChange({ ...detail, name })
      }
    />
  )
}
