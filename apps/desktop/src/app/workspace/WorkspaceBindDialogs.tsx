import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { BotTemplateDialog } from '../../components/channels/BotTemplateDialog'
import { setSidebarMode } from '../../components/sidebar/sidebarModeStore'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { isAddIntegrationKey } from '../../views/addIntegrationCatalog'
import { BindGithubDialog } from '../../views/BindGithubDialog'
import { BindGitlabDialog } from '../../views/BindGitlabDialog'
import { TeamHomeBindFlow } from '../../views/cloud/team-home-bind-flow'
import { announcePersonalCredential } from '../../views/settings/personalCredentials'

import type { WorkspaceController } from './useWorkspaceController'
import type { AddIntegrationKey } from '../../views/addIntegrationCatalog'
import type { TeamHomeBindFlowHandle } from '../../views/cloud/team-home-bind-flow'

export function WorkspaceBindDialogs({ ws }: { ws: WorkspaceController }) {
  const {
    bindGithubTarget,
    setBindGithubTarget,
    bindGitlabTarget,
    setBindGitlabTarget,
    updateTab,
    currentTeam,
    onSidebarSelect,
  } = ws
  const [retry, setRetry] = useState<{
    teamId: string
    provider: AddIntegrationKey
    sequence: number
  }>()
  const sequence = useRef(0)
  const retryFlow = useRef<TeamHomeBindFlowHandle>(null)
  const opened = useRef<typeof retry>(undefined)
  const teamId = currentTeam?.id
  const active = useRef<typeof retry>(undefined)

  // Some providers complete after the dialog is gone. Only the mounted
  // retry may close the current dialog or refresh the active team.
  useLayoutEffect(() => {
    active.current = retry?.teamId === teamId ? retry : undefined

    return () => {
      active.current = undefined
    }
  }, [retry, teamId])

  function closeRetry() {
    if (!retry || active.current !== retry) return false
    active.current = undefined
    setRetry(undefined)

    return true
  }

  useEffect(() => {
    if (!retry) return
    // A toast may outlive the team that was active when it appeared.
    if (teamId !== retry.teamId || !retryFlow.current) {
      setRetry(undefined)
      if (opened.current !== retry) onSidebarSelect('team.integrations')

      return
    }
    if (opened.current === retry) return
    opened.current = retry
    retryFlow.current.openIntegration(retry.provider)
  }, [retry, teamId, onSidebarSelect])
  const [template, setTemplate] = useState<{ id: string; version: string } | null>(() => {
    if (!import.meta.env.DEV) return null
    const params = new URLSearchParams(window.location.search)

    const id = params.get('botTemplate')
    const version = params.get('templateVersion')

    return id && version ? { id, version } : null
  })

  useEffect(() => api.onBotTemplateDeepLink(setTemplate), [])
  useEffect(() => api.onPersonalCredentialDeepLink(announcePersonalCredential), [])
  useEffect(
    () =>
      api.onConnectorStaleDeepLink(({ name, provider }) =>
        toast.error(
          t('Could not connect {name}', { name }),
          t('This connection attempt expired or was cancelled. Click Connect again.'),
          {
            action: {
              label: t('Connect'),
              onClick: () => {
                if (teamId && isAddIntegrationKey(provider))
                  setRetry({ teamId, provider, sequence: ++sequence.current })
                else onSidebarSelect('team.integrations')
              },
            },
          },
        ),
      ),
    [onSidebarSelect, teamId],
  )

  return (
    <>
      {retry && retry.teamId === teamId && (
        <TeamHomeBindFlow
          key={retry.sequence}
          ref={retryFlow}
          teamId={teamId}
          onDialogsClosed={closeRetry}
          onChanged={() => {
            if (!closeRetry()) return
            ws.updateActiveTab((tab) => ({ ...tab, refreshKey: tab.refreshKey + 1 }))
          }}
        />
      )}
      {template && currentTeam && (
        <BotTemplateDialog
          key={JSON.stringify([currentTeam.id, template.id, template.version])}
          teamId={currentTeam.id}
          template={template}
          onClose={() => setTemplate(null)}
          onOpen={(id) => {
            // Its chat is listed under Bots, so the sidebar turns there as it opens.
            setSidebarMode(currentTeam.id, 0)
            ws.workspaceActions.selectSession(id)
          }}
        />
      )}
      {bindGithubTarget && (
        <BindGithubDialog
          open
          teamId={bindGithubTarget.teamId}
          onClose={() => setBindGithubTarget(null)}
          onBound={() => {
            const target = bindGithubTarget

            setBindGithubTarget(null)
            updateTab(target.tabId, (tab) => ({
              ...tab,
              refreshKey: tab.refreshKey + 1,
            }))
          }}
        />
      )}
      {bindGitlabTarget && (
        <BindGitlabDialog
          open
          teamId={bindGitlabTarget.teamId}
          onClose={() => setBindGitlabTarget(null)}
          onBound={() => {
            const target = bindGitlabTarget

            setBindGitlabTarget(null)
            updateTab(target.tabId, (tab) => ({
              ...tab,
              refreshKey: tab.refreshKey + 1,
            }))
          }}
        />
      )}
    </>
  )
}
