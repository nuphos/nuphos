import { ChevronDown, Circle, CircleDot, Loader2 } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import {
  LOCAL_AGENT_PROVIDERS,
  WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS,
} from '../../api/local-agent-providers'
import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { RUNTIME_INSTANCES_CHANGED, useRuntimeInstances } from '../../hooks/useRuntimeInstances'
import { useThisComputer } from '../../hooks/useThisComputer'
import { t } from '../../i18n'
import { isThisComputer } from '../../lib/agentName'
import { agentProvider } from '../../types/runtime'

import { AddAgentDialog } from './AddAgentDialog'
import { Choice, ComputerOption } from './AddAgentChoice'
import { agentDisplayName } from './agentPresentation'
import { BoxAgentSetup } from './BoxAgentSetup'
import { hereFirst } from './boxDeskShelfModel'
import { openBoxPaywall } from './boxPaywallStore'
import { BOX_METRICS_POLL_MS, boxAgents, boxPollMs, boxState, isOwner } from './boxPresentation'
import { boxRestarts } from './boxRestartStore'
import { CustomAgentDialog } from './CustomAgentDialog'
import { PreviewTag } from './PreviewTag'
import { RuntimeLoginDialog } from './RuntimeLoginDialog'
import { useAgentDevices } from './useAgentDevices'

import type { AgentDevice } from '../../api'
import type { LocalAgentProvider } from '../../api/device-types'
import type { RuntimeInstance } from '../../types/runtime'

/** Offered up front; the rest are behind "More runtimes". */
const MAIN: readonly LocalAgentProvider[] = ['claude-code', 'codex']

const keyOf = (device: AgentDevice) => `${device.ownerUserId}:${device.deviceId}`

/**
 * The one way to add an account: which CLI on which computer, then its sign-in. A team
 * with no computer yet gets Add computer instead.
 */
export function AddAccountDialog({
  teamId,
  deviceId,
  onClose,
  onAdded,
}: {
  teamId: string
  /** The computer it was opened from. */
  deviceId?: string
  onClose: () => void
  onAdded?: (runtimeId: string) => void
}) {
  const devices = useAgentDevices(
    (next) => (boxRestarts.current().size ? BOX_METRICS_POLL_MS : boxPollMs(next.devices, false)),
    teamId,
    { teamId },
  )
  const catalog = useRuntimeInstances(teamId)
  const thisComputer = useThisComputer()
  const [provider, setProvider] = useState<LocalAgentProvider>('claude-code')
  const [more, setMore] = useState(false)
  // Which signed-out account to sign in, where a computer has several of the chosen CLI.
  const [account, setAccount] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  // Set by Continue when no new account is made: the signed-out one to sign in, or Custom ACP.
  const [handoff, setHandoff] = useState<RuntimeInstance | 'custom' | null>(null)
  // The computer as it was at Continue, so a refreshed list cannot change it mid-setup.
  const [started, setStarted] = useState<AgentDevice | null>(null)
  // Stays on Add computer once there, so the computer it makes does not swap the dialog away.
  const [noComputer, setNoComputer] = useState(false)

  if (!noComputer && !started && devices.list?.devices.length === 0) setNoComputer(true)
  if (noComputer)
    return <AddAgentDialog teamId={teamId} onClose={onClose} onAdded={(id) => onAdded?.(id)} />

  const isHere = (device: AgentDevice) =>
    isThisComputer(thisComputer, { userId: device.ownerUserId, deviceId: device.deviceId })
  const computers = hereFirst(devices.list?.devices ?? [], isHere)
  const usable = (device: AgentDevice) => boxState(device) === 'running'
  const device =
    started ??
    computers.find((next) => keyOf(next) === picked) ??
    computers.find((next) => next.deviceId === deviceId) ??
    computers.find(usable) ??
    computers[0]

  if (!device || catalog.loading)
    return (
      <Modal open onClose={onClose} title={t('Add account')}>
        <div className="flex items-center justify-center gap-3 p-8 text-[12.5px] text-tertiary">
          {devices.error ? (
            <>
              {t('Could not load computers.')}
              <Button size="sm" variant="secondary" onClick={devices.reload}>
                {t('Retry')}
              </Button>
            </>
          ) : (
            <Loader2 aria-label={t('Loading runtimes…')} className="h-4 w-4 animate-spin" />
          )}
        </div>
      </Modal>
    )

  const agents = boxAgents(device.deviceId, catalog.instances)
  // Signing one of these in comes before adding another account.
  const signedOut = agents.filter(
    (agent) => agent.provider === provider && agent.local?.signedIn !== true,
  )
  const idle = signedOut.find((agent) => agent.id === account) ?? signedOut[0]
  const here = isHere(device)
  const { label } = agentProvider(provider)
  // A computer runs one custom program, set by its owner alone. From another it is only added.
  const custom =
    here || (device.access === 'owner' && !agents.some((agent) => agent.provider === 'custom'))
  const providers = LOCAL_AGENT_PROVIDERS.filter((next) =>
    next === 'custom'
      ? custom
      : !(device.platform === 'win32' && WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS.includes(next)),
  )
  const done = (runtimeId: string | null) => {
    window.dispatchEvent(new Event(RUNTIME_INSTANCES_CHANGED))
    if (runtimeId) onAdded?.(runtimeId)
    onClose()
  }

  if (handoff === 'custom')
    return (
      <CustomAgentDialog other={here ? undefined : { device, teamId }} onClose={() => done(null)} />
    )
  if (handoff)
    return (
      <RuntimeLoginDialog
        teamId={teamId}
        instance={handoff}
        onClose={(connected) => done(connected ? handoff.id : null)}
      />
    )

  const resume = async (next: AgentDevice) => {
    try {
      await api.boxResume(next.deviceId, teamId)
      boxRestarts.start(next.deviceId, teamId, 'resume')
      devices.reload()
    } catch (error) {
      if (!openBoxPaywall(teamId, error, () => void resume(next)))
        toast.apiError(t('Could not resume computer'), error)
    }
  }
  let note: string | null = null

  if (provider !== 'custom' && idle)
    note = t('{name} on {computer} is signed out. Continue to sign it in.', {
      name: signedOut.length > 1 ? agentDisplayName(idle) : label,
      computer: device.label,
    })
  else if (agents.some((agent) => agent.provider === provider))
    note = t('{computer} already has a {name} account. This adds another one.', {
      name: label,
      computer: device.label,
    })

  return (
    <BoxAgentSetup
      teamId={teamId}
      device={device}
      provider={provider}
      agents={agents}
      blocked={!usable(device) || !providers.includes(provider)}
      onStart={() => setStarted(device)}
      {...(provider === 'custom' || idle ? { onHandoff: () => setHandoff(idle ?? 'custom') } : {})}
      onDone={done}
      picker={
        <>
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-[12px] font-medium text-secondary">
              {t('Account')}
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {providers
                .filter((next) => more || next === provider || MAIN.includes(next))
                .map((next) => {
                  const cli = agentProvider(next)

                  return (
                    <Choice
                      key={next}
                      icon={<AgentProviderIcon provider={next} className="h-4 w-4" />}
                      title={next === 'custom' ? t('Custom ACP') : cli.label}
                      description={
                        next === 'claude-code' || next === 'codex' ? (
                          t('{account} account', { account: cli.account })
                        ) : cli.preview ? (
                          <PreviewTag />
                        ) : null
                      }
                      selected={next === provider}
                      onClick={() => setProvider(next)}
                    />
                  )
                })}
            </div>
            {!more && (
              <button
                type="button"
                onClick={() => setMore(true)}
                className="flex items-center gap-1 text-[12px] text-tertiary hover:text-main"
              >
                {t('More runtimes')}
                <ChevronDown aria-hidden className="h-3 w-3" />
              </button>
            )}
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-[12px] font-medium text-secondary">
              {t('Computer')}
            </legend>
            {computers.map((next) => (
              <ComputerOption
                key={keyOf(next)}
                teamId={teamId}
                device={next}
                here={isHere(next)}
                selected={keyOf(next) === keyOf(device)}
                onSelect={() => {
                  setStarted(null)
                  setPicked(keyOf(next))
                }}
                onResume={() => void resume(next)}
              />
            ))}
          </fieldset>
          {provider !== 'custom' && signedOut.length > 1 && (
            <div className="space-y-2">
              {signedOut.map((agent) => {
                const Mark = agent === idle ? CircleDot : Circle

                return (
                  <Choice
                    key={agent.id}
                    icon={<Mark aria-hidden className="h-4 w-4" />}
                    title={agentDisplayName(agent)}
                    description={null}
                    selected={agent === idle}
                    onClick={() => setAccount(agent.id)}
                  />
                )
              })}
            </div>
          )}
          {note && <p className="text-[12.5px] text-secondary">{note}</p>}
          {!isOwner(device) && (
            <p className="text-[12.5px] text-secondary">
              {t('Everyone who can use this computer can run tasks on this account.')}
            </p>
          )}
        </>
      }
    />
  )
}
