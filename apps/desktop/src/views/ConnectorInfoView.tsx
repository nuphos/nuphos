import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { toast } from '../components/ui/toast'
import { t } from '../i18n'
import { CONNECTOR_INFO_LABELS } from '../lib/appRoutes'
import { useTeamRole } from '../hooks/useTeamRole'
import { mcpServersQuery } from '../lib/query/mcp-servers'

import { installedConnectorAddAction } from './cloud/connector-actions'
import { TeamHomeBindFlow } from './cloud/team-home-bind-flow'
import { ConnectorInfoPage } from './connector-info/ConnectorInfoPage'
import { ConnectorInfoSkeleton } from './connector-info/ConnectorInfoSkeleton'
import { ConnectorManagementSection } from './connector-info/ConnectorManagementSection'
import { DisconnectConnectorDialog } from './connector-info/DisconnectConnectorDialog'
import { loadConnectorInfos } from './connector-info/loadConnectorInfo'
import { ManagedConnectorInfoView } from './connector-info/ManagedConnectorDetail'
import { hasConnectorManagement } from './connector-info/managementProviders'
import { mcpServerConnectionMeta, useCustomMcpOAuthReload } from './connector-info/mcpServerActions'
import { McpServerEditorDialog } from './connector-info/McpServerEditorDialog'
import { useEscapeToExit } from './connector-info/useEscapeToExit'
import { ManageOnpremCredentialDialog } from './ManageOnpremCredentialDialog'
import { ReplaceInstaboxKeyDialog } from './ReplaceInstaboxKeyDialog'
import { useResetOnKey } from './useResetOnKey'

import type { ConnectorInfoProvider } from '../lib/appRoutes'
import type { ManagedConnectorView, OnpremCluster } from '../types'
import type { TeamHomeBindFlowHandle } from './cloud/team-home-bind-flow'
import type { ConnectorInfoAction } from './connector-info/ConnectorInfoPage'
import type { DisconnectTarget } from './connector-info/DisconnectConnectorDialog'
import type { LoadedConnectorInfo } from './connector-info/loadConnectorInfo'
import type { McpServerEditorTarget } from './connector-info/mcpServerEditorDraft'

// Every installed connector row opens this shared info page. Providers with a
// resource browser expose it as a primary action; providers with management UI
// render that UI below the same identity, connection, and information shell.
export {
  CONNECTOR_INFO_PROVIDERS,
  CONNECTOR_INFO_LABELS,
  type ConnectorInfoProvider,
} from '../lib/appRoutes'

/** On-prem clusters edit their access credential from the detail view. */
function withManageAccess(
  actions: ConnectorInfoAction[],
  cluster: OnpremCluster | undefined,
  open: (cluster: OnpremCluster) => void,
): ConnectorInfoAction[] {
  return cluster
    ? [...actions, { label: t('Manage access'), onOpen: () => open(cluster) }]
    : actions
}

/**
 * Shared connector-info page. Fetches its own binding by id so a deep-linked
 * /connectors/<provider>/<id> URL restores without any tab-local state.
 */
export function ConnectorInfoView({
  teamId,
  currentUserId,
  provider,
  connectorId,
  refreshKey,
  onNameResolved,
  inAppActionsForConnection,
  disconnectActionForConnection,
  onpremCluster,
  managedConnector,
  attentionForConnection,
  onExit,
  onConnectionsChanged,
  onOpenAgentChat,
  onOpenSettingsSection,
}: {
  teamId: string
  currentUserId: string
  provider: ConnectorInfoProvider
  connectorId: string
  refreshKey: number
  /** Reports the connector's display name so the breadcrumb/tab can refine a
   *  URL-restored placeholder label. */
  onNameResolved?: (name: string) => void
  /** Optional jump to the connector's dedicated in-app page (devices, monitors,
   *  dashboards, …) when one exists. */
  inAppActionsForConnection: (connectorId: string) => ConnectorInfoAction[]
  /** Returns the provider's existing unbind action for this connection. */
  disconnectActionForConnection: (connectorId: string) => (() => Promise<void>) | undefined
  /** The on-prem cluster behind a connection, for its access-credential editor. */
  onpremCluster?: (connectorId: string) => OnpremCluster | undefined
  managedConnector?: ManagedConnectorView
  /** What a connection needs before it works again; undefined when healthy. */
  attentionForConnection?: (connectorId: string) => string | undefined
  /** Returns to the Connectors list; Esc calls it when nothing else claims the key. */
  onExit?: () => void
  onConnectionsChanged: () => void
  /** Prefill a fresh Agent conversation so the user can review or adjust the task. */
  onOpenAgentChat: (prompt: string, options?: { send?: boolean }) => void
  onOpenSettingsSection: (section: string) => void
}) {
  const bindFlowRef = useRef<TeamHomeBindFlowHandle>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [connections, setConnections] = useState<LoadedConnectorInfo[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(
    connectorId === 'all' ? null : connectorId,
  )
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading')
  const [disconnectTarget, setDisconnectTarget] = useState<DisconnectTarget | null>(null)
  const [manageAccess, setManageAccess] = useState<OnpremCluster | null>(null)
  const [replaceKey, setReplaceKey] = useState<{ id: string; name: string } | null>(null)
  const [mcpEditor, setMcpEditor] = useState<McpServerEditorTarget>(null)
  const isAdmin = useTeamRole(teamId) === 'ADMINISTRATOR'
  const mcpServers = useQuery({ ...mcpServersQuery(teamId), enabled: provider === 'mcp' }).data

  useCustomMcpOAuthReload(provider === 'mcp', () => setReloadKey((key) => key + 1))

  useResetOnKey(
    `${teamId}|${provider}|${connectorId}|${String(refreshKey)}|${String(reloadKey)}`,
    () => setState('loading'),
  )
  useEffect(() => {
    if (provider === 'monid') return
    let cancelled = false

    loadConnectorInfos(teamId, provider)
      .then((next) => {
        if (cancelled) return
        setConnections(next)
        setState(next.length > 0 ? 'ready' : 'missing')
        setSelectedId((current) => {
          if (current && next.some((connection) => connection.id === current)) return current
          if (connectorId !== 'all' && next.some((connection) => connection.id === connectorId)) {
            return connectorId
          }
          if (next.length === 1) return next[0].id

          return null
        })
        if (next.length > 0) onNameResolved?.(CONNECTOR_INFO_LABELS[provider])
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setState('missing')
        toast.apiError(t('Could not load connector'), e)
      })

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamId, provider, connectorId, refreshKey, reloadKey])

  const rootRef = useRef<HTMLDivElement>(null)

  useEscapeToExit(onExit, rootRef)

  const providerLabel = CONNECTOR_INFO_LABELS[provider]
  const addAction = provider === 'mcp' && !isAdmin ? null : installedConnectorAddAction(provider)
  const mcpMeta = (id: string) =>
    mcpServerConnectionMeta({
      teamId,
      server: mcpServers?.find((server) => server.id === id) ?? null,
      isAdmin,
      onEdit: setMcpEditor,
      onChanged: onBindingsChanged,
    })
  const disconnectAction = (id: string) =>
    provider === 'mcp' ? mcpMeta(id).disconnectAction : disconnectActionForConnection(id)
  const onBindingsChanged = () => {
    setReloadKey((key) => key + 1)
    onConnectionsChanged()
  }

  if (provider === 'monid') {
    return (
      <ManagedConnectorInfoView
        teamId={teamId}
        connector={managedConnector}
        rootRef={rootRef}
        onConnectionsChanged={onBindingsChanged}
      />
    )
  }

  return (
    <div
      ref={rootRef}
      data-connector-detail
      className="connector-quiet-focus flex-1 min-h-0 overflow-y-auto scrollbar-thin selectable"
    >
      {state !== 'ready' && (
        <>
          {state === 'loading' && <ConnectorInfoSkeleton />}
          {state === 'missing' && (
            <div className="w-full px-8 pb-8 pt-2">
              <div className="text-[12.5px] text-tertiary">
                {t('No connections were found for this connector.')}
              </div>
            </div>
          )}
        </>
      )}
      {state === 'ready' && connections.length > 0 && (
        <ConnectorInfoPage
          provider={provider}
          providerLabel={providerLabel}
          connections={connections.map((connection) => ({
            ...connection,
            inAppActions: [
              ...withManageAccess(
                inAppActionsForConnection(connection.id),
                provider === 'onprem-k8s' ? onpremCluster?.(connection.id) : undefined,
                setManageAccess,
              ),
              ...(provider === 'instabox'
                ? [
                    {
                      label: t('Replace key'),
                      onOpen: () =>
                        setReplaceKey({ id: connection.id, name: connection.info.name }),
                    },
                  ]
                : []),
              ...(provider === 'mcp' ? mcpMeta(connection.id).actions : []),
            ],
            canDisconnect: Boolean(disconnectAction(connection.id)),
            disconnectLabel:
              provider === 'mcp' ? mcpMeta(connection.id).disconnectLabel : undefined,
            statusLabel: provider === 'mcp' ? mcpMeta(connection.id).statusLabel : undefined,
            statusTone: provider === 'mcp' ? mcpMeta(connection.id).statusTone : undefined,
            attention: attentionForConnection?.(connection.id),
            details:
              connection.id === selectedId && hasConnectorManagement(provider) ? (
                <ConnectorManagementSection
                  teamId={teamId}
                  currentUserId={currentUserId}
                  provider={provider}
                  connectorId={connection.id}
                  info={connection.info}
                  refreshKey={refreshKey + reloadKey}
                  onOpenAgentChat={onOpenAgentChat}
                  onChanged={onBindingsChanged}
                />
              ) : undefined,
          }))}
          selectedId={selectedId}
          onSelect={setSelectedId}
          addAction={
            addAction
              ? {
                  label: addAction.mode === 'install' ? t('Add connection') : addAction.label,
                  onClick: () => bindFlowRef.current?.openIntegration(provider, addAction.mode),
                }
              : undefined
          }
          onDisconnect={(id, name) => {
            const action = disconnectAction(id)

            if (action) setDisconnectTarget({ id, name, action })
          }}
        />
      )}
      <TeamHomeBindFlow
        ref={bindFlowRef}
        teamId={teamId}
        onOpenAgentChat={(prompt) => onOpenAgentChat(prompt)}
        onOpenSettingsSection={onOpenSettingsSection}
        onChanged={onBindingsChanged}
        onFocusConnector={(detail) => {
          if (detail.provider === provider) setSelectedId(detail.connectorId)
        }}
      />
      {manageAccess && (
        <ManageOnpremCredentialDialog
          teamId={teamId}
          cluster={manageAccess}
          onClose={() => setManageAccess(null)}
          onSaved={onBindingsChanged}
        />
      )}
      {replaceKey && (
        <ReplaceInstaboxKeyDialog
          teamId={teamId}
          account={replaceKey}
          onClose={() => setReplaceKey(null)}
          onSaved={onBindingsChanged}
        />
      )}
      <McpServerEditorDialog
        teamId={teamId}
        target={mcpEditor}
        onClose={() => setMcpEditor(null)}
        onSaved={onBindingsChanged}
      />
      {disconnectTarget && (
        <DisconnectConnectorDialog
          target={disconnectTarget}
          onClose={() => setDisconnectTarget(null)}
          onFailed={onBindingsChanged}
          onDisconnected={(id) => {
            const remaining = connections.filter((connection) => connection.id !== id)

            setConnections(remaining)
            setSelectedId(remaining.length === 1 ? remaining[0].id : null)
            setState(remaining.length > 0 ? 'ready' : 'missing')
            setDisconnectTarget(null)
            onConnectionsChanged()
          }}
        />
      )}
    </div>
  )
}
