import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { useLocalRuntimeState } from '../../hooks/useLocalRuntimeState'
import { RUNTIME_INSTANCES_CHANGED } from '../../hooks/useRuntimeInstances'
import { useThisComputer } from '../../hooks/useThisComputer'
import { t } from '../../i18n'
import { agentProvider } from '../../types/runtime'

import { isCustomProviderAgent, ownCliProvider } from './agentPresentation'
import { localProviderCalls, remoteProviderCalls } from './customProviderCalls'
import { CustomProviderForm } from './CustomProviderForm'

import type { CustomProviderAgent, CustomProviderSaved } from '../../api'
import type { RuntimeInstance } from '../../types/runtime'
import type { ProviderCalls } from './customProviderCalls'

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/**
 * A model provider of the user's own for one agent: a base URL, a key and optional model ids,
 * used the way the agent's own CLI supports one. The key goes to the agent's computer once and
 * is never shown again. This computer's own agent reads the saved value from the local runtime's
 * broadcast; another computer is asked for it, and shows nothing here unless it answers.
 */
export function CustomProviderSettings({
  teamId,
  instance,
  remote,
}: {
  teamId: string
  instance: RuntimeInstance
  /** Another computer that takes one from here, for a viewer who may set it. */
  remote: boolean
}) {
  const { provider, local } = instance
  const own = ownCliProvider(instance, useThisComputer())

  if (own) return <LocalProvider provider={own} instanceId={local?.instanceId} />
  if (!remote || !local || !isCustomProviderAgent(provider)) return null

  return (
    <RemoteProvider
      teamId={teamId}
      deviceId={local.deviceId}
      agent={local.instanceId ?? provider}
      provider={provider}
    />
  )
}

function LocalProvider({
  provider,
  instanceId,
}: {
  provider: CustomProviderAgent
  /** An added agent, which keeps a provider of its own. */
  instanceId?: string
}) {
  const state = useLocalRuntimeState()
  const agent = instanceId
    ? state?.instances?.find((added) => added.instanceId === instanceId)
    : state?.agents[provider]

  if (!agent?.available) return null
  const { cli } = agent

  return (
    <ProviderRow
      provider={provider}
      saved={
        instanceId ? state?.instanceProviders?.[instanceId] : state?.customProviders?.[provider]
      }
      signedOut={Boolean(cli?.installed && cli.customProvider && cli.loggedIn !== true)}
      {...localProviderCalls(provider, instanceId)}
    />
  )
}

function RemoteProvider({
  teamId,
  deviceId,
  agent,
  provider,
}: {
  teamId: string
  deviceId: string
  /** An added agent's instance id, or the provider for the computer's own. */
  agent: string
  provider: CustomProviderAgent
}) {
  const { data: saved, refetch } = useQuery({
    queryKey: ['device', deviceId, 'custom-provider', agent],
    queryFn: () => api.boxCustomProvider(deviceId, teamId, agent),
    retry: false,
  })
  const { test, save } = remoteProviderCalls(deviceId, teamId, agent)

  // Not answered yet, or its computer cannot be reached.
  if (saved === undefined) return null

  return (
    <ProviderRow
      provider={provider}
      saved={saved ?? undefined}
      // OpenCode takes a gateway without a key.
      signedOut={saved?.hasKey === false && provider !== 'opencode'}
      test={test}
      save={async (value) => {
        await save(value)
        window.dispatchEvent(new Event(RUNTIME_INSTANCES_CHANGED))
        await refetch()
      }}
    />
  )
}

function ProviderRow({
  provider,
  saved,
  signedOut,
  test,
  save,
}: {
  provider: CustomProviderAgent
  saved: CustomProviderSaved | undefined
  /** Its key, or Google Cloud's sign-in, cannot be read. */
  signedOut: boolean
} & ProviderCalls) {
  const name = agentProvider(provider).label
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)

  async function remove() {
    setRemoving(true)
    try {
      await save(null)
      toast.success(t('Custom provider removed'))
    } catch (cause) {
      toast.apiError(t('Could not remove the custom provider'), cause)
    } finally {
      setRemoving(false)
    }
  }

  if (editing)
    return (
      <CustomProviderForm
        provider={provider}
        test={test}
        saved={saved}
        onCancel={() => setEditing(false)}
        onSave={async (value) => {
          await save(value)
          setEditing(false)
          toast.success(t('Custom provider saved'))
        }}
      />
    )

  return (
    <div className="flex items-start justify-between gap-4 px-5 py-4">
      <div className="min-w-0 space-y-0.5 text-[12px] text-tertiary">
        <div className="text-[13px] font-medium text-main">{t('Custom provider')}</div>
        {saved ? (
          <>
            <div className="truncate" title={saved.baseUrl}>
              {saved.type === 'google-cloud'
                ? `${t('Google Cloud')} · ${saved.project ?? ''} · ${saved.location ?? ''}`
                : hostOf(saved.baseUrl)}
              {saved.models.length > 0 && <span> · {saved.models.join(', ')}</span>}
            </div>
            {signedOut && (
              <div role="alert" className="text-error">
                {saved.type === 'google-cloud'
                  ? t(
                      'Not signed in to Google Cloud on this computer. Run gcloud auth application-default login.',
                    )
                  : t(
                      'Could not read the custom provider’s API key. Edit it to enter the key again.',
                    )}
              </div>
            )}
          </>
        ) : (
          <div>
            {t('Use your own gateway or a compatible API instead of signing in to {name}.', {
              name,
            })}
          </div>
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        {saved && (
          <Button size="sm" variant="ghost" disabled={removing} onClick={() => void remove()}>
            {t('Remove')}
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={removing} onClick={() => setEditing(true)}>
          {saved ? t('Edit') : t('Set up')}
        </Button>
      </div>
    </div>
  )
}
