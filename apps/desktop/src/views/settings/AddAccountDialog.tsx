import { ChevronDown, Circle, CircleDot, Loader2, Play } from 'lucide-react'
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
import { Choice } from './AddAgentChoice'
import { newAgentAction } from './agentPresentation'
import { BoxAgentSetup } from './BoxAgentSetup'
import { hereFirst } from './boxDeskShelfModel'
import { openBoxPaywall } from './boxPaywallStore'
import {
  BOX_BADGE,
  BOX_METRICS_POLL_MS,
  boxActions,
  boxAgents,
  boxPollMs,
  boxState,
  isOwner,
} from './boxPresentation'
import { boxRestarts } from './boxRestartStore'
import { outdatedNotice } from './computerOutdated'
import { CustomAgentDialog } from './CustomAgentDialog'
import { PreviewTag } from './PreviewTag'
import { RuntimeLoginDialog } from './RuntimeLoginDialog'
import { useAgentDevices } from './useAgentDevices'
import { useComputerOwner } from './useComputerOwner'

import type { AgentDevice } from '../../api'
import type { LocalAgentProvider } from '../../api/device-types'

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
  const [picked, setPicked] = useState<string | null>(null)
  // Set by Continue when no new account is made: a signed-out one signs in, or Custom ACP.
  const [handoff, setHandoff] = useState<'signIn' | 'custom' | null>(null)
  // Stays on Add computer once there, so the computer it makes does not swap the dialog away.
  const [noComputer, setNoComputer] = useState(false)

  if (!noComputer && devices.list?.devices.length === 0) setNoComputer(true)
  if (noComputer)
    return <AddAgentDialog teamId={teamId} onClose={onClose} onAdded={(id) => onAdded?.(id)} />

  const isHere = (device: AgentDevice) =>
    isThisComputer(thisComputer, { userId: device.ownerUserId, deviceId: device.deviceId })
  const computers = hereFirst(devices.list?.devices ?? [], isHere)
  const usable = (device: AgentDevice) => boxState(device) === 'running' && !device.outdated
  const device =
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
  const action = newAgentAction(agents, provider)
  const idle = 'signIn' in action ? agents.find((agent) => agent.id === action.signIn) : undefined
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
  if (handoff === 'signIn' && idle)
    return (
      <RuntimeLoginDialog
        teamId={teamId}
        instance={idle}
        onClose={(connected) => done(connected ? idle.id : null)}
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
      name: label,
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
      onStart={() => setPicked(keyOf(device))}
      {...(provider === 'custom' || idle
        ? { onHandoff: () => setHandoff(idle ? 'signIn' : 'custom') }
        : {})}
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
                selected={next === device}
                onSelect={() => setPicked(keyOf(next))}
                onResume={() => void resume(next)}
              />
            ))}
          </fieldset>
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

function ComputerOption({
  teamId,
  device,
  here,
  selected,
  onSelect,
  onResume,
}: {
  teamId: string
  device: AgentDevice
  here: boolean
  selected: boolean
  onSelect: () => void
  onResume: () => void
}) {
  const owner = useComputerOwner(teamId, device)
  const state = boxState(device)
  const outdated = outdatedNotice(device, here)
  const ready = state === 'running' && !outdated
  const resumable = device.box !== undefined && boxActions(state).resume
  let status = [
    BOX_BADGE[state].label,
    here && t('This computer'),
    owner?.name && t('Shared by {name}', { name: owner.name }),
  ]
    .filter(Boolean)
    .join(' · ')

  if (outdated) status = `${outdated.text} · ${outdated.hint}`
  else if (!device.box && !ready) status = t('Offline · open Nuphos on it')
  const Mark = selected ? CircleDot : Circle

  return (
    <div className="flex items-center gap-2">
      <Choice
        icon={<Mark aria-hidden className="h-4 w-4" />}
        title={device.label}
        description={status}
        selected={selected}
        disabled={!ready}
        onClick={onSelect}
      />
      {resumable && (
        <Button size="sm" type="button" variant="secondary" onClick={onResume}>
          <Play className="h-3 w-3" />
          {t('Resume')}
        </Button>
      )}
    </div>
  )
}
