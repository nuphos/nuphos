import { CircleCheck, Loader2, Package } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { t } from '../../i18n'
import { agentProvider } from '../../types/runtime'

import { NUPHOS_SOFTWARE } from './computerSoftware'

import type { AgentProvider } from '../../types/runtime'
import type { SoftwareRow } from './computerSoftware'

const softwareName = (id: SoftwareRow['id']) =>
  id === NUPHOS_SOFTWARE ? 'Nuphos' : agentProvider(id).label

function Versions({ row }: { row: SoftwareRow }) {
  if (row.updating)
    return (
      <>{row.latest ? t('Installing v{version}…', { version: row.latest }) : t('Installing…')}</>
    )
  if (!row.newer) return <>{row.current ?? '—'}</>

  return (
    <>
      {row.current} → <span className="font-medium text-main">{row.latest}</span>
    </>
  )
}

function SoftwareItem({
  row,
  busy,
  onUpdate,
}: {
  row: SoftwareRow
  busy: boolean
  onUpdate: () => void
}) {
  const name = softwareName(row.id)

  return (
    <li className="flex min-h-[52px] items-center gap-3 px-4 py-2.5">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center text-main">
        {row.id === NUPHOS_SOFTWARE ? (
          <Package aria-hidden strokeWidth={1.5} className="h-[18px] w-[18px]" />
        ) : (
          <AgentProviderIcon provider={row.id} className="h-[18px] w-[18px]" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-main">{name}</div>
        <div className="text-[12px] tabular-nums text-tertiary" role="status">
          <Versions row={row} />
        </div>
        {row.error && !row.updating && (
          <p className="mt-0.5 break-words text-[12px] text-status-danger">
            {t('Update failed')} · {row.error}
          </p>
        )}
      </div>
      {row.updating && (
        <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin text-tertiary" />
      )}
      {row.updatable && (
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          aria-label={t('Update {name}', { name })}
          onClick={onUpdate}
        >
          {row.error ? t('Retry') : t('Update')}
        </Button>
      )}
      {!row.updating && !row.newer && row.current && row.latest && (
        <CircleCheck
          role="img"
          aria-label={t('Up to date')}
          strokeWidth={1.5}
          className="h-4 w-4 shrink-0 text-status-success"
        />
      )}
    </li>
  )
}

/**
 * What a Box runs, each with its own Update. An agent CLI's restarts only that CLI's agents;
 * Nuphos's restarts Nuphos on the Box, so the row that opened this asks and follows it.
 */
export function ComputerSoftwareDialog({
  open,
  teamId,
  runtimeId,
  label,
  rows,
  reload,
  onUpdateHost,
  onClose,
}: {
  open: boolean
  teamId: string
  /** Any agent on the Box: each updates the same host's CLIs. */
  runtimeId: string
  label: string
  rows: SoftwareRow[]
  reload: () => Promise<void>
  onUpdateHost: () => void
  onClose: () => void
}) {
  const [asking, setAsking] = useState(false)
  // Kept once answered: the confirmation still names it while it fades out.
  const [confirming, setConfirming] = useState<{ id: AgentProvider; version: string }>()
  const name = confirming ? softwareName(confirming.id) : ''
  // One update runs at a time.
  const busy = rows.some((row) => row.updating)

  // A refusal shows in the confirmation.
  async function update(target: string) {
    await api.atlasRequestRuntimeUpdate(teamId, runtimeId, target)
    // The host reports the update before it answers.
    await reload()
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={t('Software')}
        description={label}
        focusFirstControl={false}
        footer={
          <div className="flex justify-end px-5 py-3">
            <Button size="sm" onClick={onClose}>
              {t('Done')}
            </Button>
          </div>
        }
      >
        <div className="space-y-3 p-5">
          <ul className="rounded-lg border border-line-control/70 bg-surface py-1">
            {rows.map((row) => (
              <SoftwareItem
                key={row.id}
                row={row}
                busy={busy}
                onUpdate={() => {
                  if (row.id === NUPHOS_SOFTWARE) return onUpdateHost()
                  setConfirming({ id: row.id, version: row.latest ?? '' })
                  setAsking(true)
                }}
              />
            ))}
          </ul>
          {rows.some((row) => row.updatable) && (
            <p className="text-[12px] text-tertiary">
              {t(
                'Updating a CLI restarts only that CLI, so only its running Tasks stop. Updating Nuphos stops every Task running on this computer.',
              )}
            </p>
          )}
        </div>
      </Modal>
      <ConfirmDialog
        open={open && asking}
        title={t('Update {name}?', { name })}
        confirmLabel={t('Update and restart')}
        description={t(
          'This restarts {name} on {label} now to install v{version}. A {name} Task running on it stops where it is; other Tasks keep running. Send a message to continue a stopped Task.',
          { name, label, version: confirming?.version ?? '' },
        )}
        onConfirm={() => (confirming ? update(confirming.id) : undefined)}
        onClose={() => setAsking(false)}
      />
    </>
  )
}
