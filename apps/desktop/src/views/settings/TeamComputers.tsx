import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api'
import { relativeTimeFromNow } from '../../components/agent/panel/textUtils'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { RUNTIME_INSTANCES_CHANGED } from '../../hooks/useRuntimeInstances'
import { t } from '../../i18n'
import { teamComputersQuery, teamRosterQuery } from '../../lib/query/team'

import { deleteBox } from './boxDelete'
import { machineLine } from './boxPresentation'
import { ownerName } from './computerOwner'
import { teamRemoval } from './removalPresentation'
import { PanelHeading } from './RuntimePanel'

import type { TeamComputer } from '../../api/device-types'

/** Every computer in the team, for its administrators to remove, also one whose owner left.
 *  Seeing one here does not let them use it. */
export function TeamComputers({ teamId, onChanged }: { teamId: string; onChanged: () => void }) {
  const { data: computers, isError, refetch } = useQuery(teamComputersQuery(teamId))
  const { data: people } = useQuery(teamRosterQuery(teamId))
  const [confirming, setConfirming] = useState<TeamComputer | null>(null)
  const removal = confirming && teamRemoval(confirming)

  const remove = async ({ box, deviceId, label, ownerUserId }: TeamComputer, error: string) => {
    try {
      await (box
        ? deleteBox(label)(deviceId, teamId)
        : api.teamComputerRemove(teamId, ownerUserId, deviceId))
    } catch (cause) {
      toast.apiError(error, cause)
    }
    // Also after a failure: someone else may have removed it first.
    onChanged()
    window.dispatchEvent(new Event(RUNTIME_INSTANCES_CHANGED))
  }

  if (!computers?.length && !isError) return null

  return (
    <div className="mt-8">
      <PanelHeading
        title={t('Team computers')}
        hint={t(
          'Every computer in this team, including those of people who left. You can remove one, but use it only if it is shared with you.',
        )}
      />
      {!computers && (
        <div role="status" className="flex items-center gap-3 text-[12px] text-tertiary">
          {t('Could not load computers.')}
          <Button size="sm" variant="secondary" onClick={() => void refetch()}>
            {t('Retry')}
          </Button>
        </div>
      )}
      <ul className="space-y-2">
        {computers?.map((computer) => (
          <li
            // One machine signed in with two accounts is listed once for each.
            key={`${computer.ownerUserId}:${computer.deviceId}`}
            className="flex items-center gap-4 rounded-lg border border-line-control/70 bg-surface px-4 py-3"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[13.5px] font-medium text-main">
                <span className="truncate">{computer.label}</span>
                {!computer.ownerIsMember && (
                  <span className="shrink-0 rounded bg-state-selected px-1.5 py-0.5 text-[11px] font-normal text-secondary">
                    {t('Former member')}
                  </span>
                )}
              </div>
              <p className="mt-0.5 truncate text-[12.5px] text-tertiary">
                {[
                  ownerName(computer.ownerUserId, people ?? null),
                  machineLine(computer),
                  computer.lastSeenAt &&
                    t('Last online {when}', { when: relativeTimeFromNow(computer.lastSeenAt) }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={teamRemoval(computer).title}
              onClick={() => setConfirming(computer)}
            >
              {teamRemoval(computer).action}
            </Button>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={confirming !== null}
        title={removal?.title ?? ''}
        description={removal?.description}
        confirmLabel={removal?.confirm}
        destructive
        onConfirm={async () => {
          if (confirming && removal) await remove(confirming, removal.error)
        }}
        onClose={() => setConfirming(null)}
      />
    </div>
  )
}
