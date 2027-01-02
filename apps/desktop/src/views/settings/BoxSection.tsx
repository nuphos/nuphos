import clsx from 'clsx'
import { useEffect, useRef } from 'react'

import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { RUNTIME_INSTANCES_CHANGED } from '../../hooks/useRuntimeInstances'
import { useThisComputer } from '../../hooks/useThisComputer'
import { useWorkspaceTab } from '../../hooks/useWorkspaceTab'
import { t } from '../../i18n'
import { isThisComputer } from '../../lib/agentName'

import { DeskShelf } from './BoxDeskShelf'
import { hereFirst } from './boxDeskShelfModel'
import {
  BOX_METRICS_POLL_MS,
  boxAgents,
  boxPollMs,
  boxSetupFailed,
  vanishedBoxes,
} from './boxPresentation'
import { boxRestartEnded } from './boxRestartPresentation'
import { boxRestarts } from './boxRestartStore'
import { BoxRow } from './BoxRow'
import { PanelHeading } from './RuntimePanel'
import { TeamComputers } from './TeamComputers'
import { useAdminName } from './useAdminName'
import { useAgentDevices } from './useAgentDevices'

import './BoxLoading.css'

import type { AgentDevice } from '../../api'
import type { RuntimeInstance } from '../../types/runtime'

// Metrics change every reading without changing the runtime catalog.
function deviceConfiguration({
  metrics: _metrics,
  metricsStatus: _status,
  metricsReceivedAt: _received,
  ...device
}: AgentDevice) {
  return device
}

/** The signed-in user's own Boxes, above the team's agents. Hidden when the backend has no Box provider. */
export function BoxSection({
  teamId,
  instances,
  onSelect,
  onAddComputer,
  canCreate,
}: {
  teamId: string
  /** Only the team's administrators add computers, from Add computer, and manage
   *  everyone's; the backend enforces it. */
  canCreate: boolean
  instances: RuntimeInstance[]
  onSelect: (runtimeId: string) => void
  /** Any member may add their own computer; the dialog offers a Box only to administrators. */
  onAddComputer: () => void
}) {
  const thisComputer = useThisComputer()
  const previous = useRef<AgentDevice[]>([])
  const { isActive } = useWorkspaceTab()
  const {
    list,
    error: loadError,
    reload,
  } = useAgentDevices(
    // A restarting host comes back without the user acting.
    (next) => (boxRestarts.current().size ? BOX_METRICS_POLL_MS : boxPollMs(next.devices, false)),
    // A list is the team's: one taken before a team change never settles the new team's Boxes.
    teamId,
    {
      metrics: true,
      enabled: isActive,
      teamId,
    },
  )

  useEffect(() => {
    if (!list) return
    // The agents under each Box come from the runtime catalog: refresh it when the list changes.
    if (
      JSON.stringify(previous.current.map(deviceConfiguration)) !==
      JSON.stringify(list.devices.map(deviceConfiguration))
    )
      window.dispatchEvent(new Event(RUNTIME_INSTANCES_CHANGED))
    for (const device of vanishedBoxes(previous.current, list.devices)) {
      const { title, description } = boxSetupFailed(device.label)

      toast.error(title, description)
    }
    for (const { device, kind, outcome } of boxRestarts.settle(list.devices, teamId)) {
      const notice = device && boxRestartEnded(kind, outcome, device.label, !device.box)

      if (notice?.tone === 'error') toast.error(notice.title, notice.description)
      else if (notice) toast.success(notice.title, notice.description)
    }
    previous.current = list.devices
  }, [list, teamId])

  // Everything ever registered stays listed; only its status follows presence.
  const isHere = (device: AgentDevice) =>
    isThisComputer(thisComputer, { userId: device.ownerUserId, deviceId: device.deviceId })
  const owned = hereFirst(list?.devices ?? [], isHere)
  // Members cannot create a Box: say who can, where the button would be.
  const admin = useAdminName(teamId, !canCreate && Boolean(list?.boxAvailable))

  return (
    <section aria-label={t('Computers')} className="min-w-0">
      <PanelHeading
        title={t('Computers')}
        right={
          <div className="flex items-center gap-3">
            {list?.boxAvailable && !canCreate && (
              <span className="text-[11.5px] text-tertiary">
                {admin
                  ? t('Ask {name} to rent a computer from Nuphos.', { name: admin })
                  : t('Administrators rent computers from Nuphos.')}
              </span>
            )}
            <Button size="sm" variant="secondary" onClick={onAddComputer}>
              {t('Add computer')}
            </Button>
          </div>
        }
      />
      <div
        className={clsx('box-loading t-skel', list && 'is-revealed')}
        aria-busy={!list && !loadError}
      >
        {!list && loadError ? (
          <div
            role="status"
            className="flex h-[240px] items-center gap-3 text-[12px] text-tertiary"
          >
            {t('Could not load computers.')}
            <Button size="sm" variant="secondary" onClick={reload}>
              {t('Retry')}
            </Button>
          </div>
        ) : (
          <div className="t-skel-skeleton is-pulsing" aria-hidden="true">
            <div className="flex w-[300px] flex-col">
              <div className="mx-[10px] mb-[42px] mt-[44px] h-[184px] rounded-xl bg-state-selected" />
              <div className="h-px bg-state-selected" />
              <div className="mt-3 h-4 w-40 rounded bg-state-selected" />
              <div className="mt-2 h-3 w-52 rounded bg-state-selected" />
            </div>
          </div>
        )}
        <div className="t-skel-content">
          {owned.length > 0 && (
            <DeskShelf>
              {owned.map((device) => (
                <BoxRow
                  thisComputer={isHere(device)}
                  // One machine signed in with two accounts is listed once for each.
                  key={`${device.ownerUserId}:${device.deviceId}`}
                  teamId={teamId}
                  device={device}
                  agents={boxAgents(device.deviceId, instances)}
                  onSelect={onSelect}
                  onChanged={reload}
                />
              ))}
            </DeskShelf>
          )}
        </div>
      </div>
      {canCreate && <TeamComputers teamId={teamId} onChanged={reload} />}
    </section>
  )
}
