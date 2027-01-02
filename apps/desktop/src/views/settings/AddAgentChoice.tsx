import clsx from 'clsx'
import { Box, Circle, CircleDot, Laptop, Play } from 'lucide-react'

import { Button } from '../../components/ui/button'
import { t } from '../../i18n'

import { RENTED_COMPUTER_DESCRIPTION } from './boxCreatePresentation'
import { BOX_BADGE, boxActions, boxState } from './boxPresentation'
import { outdatedNotice } from './computerOutdated'
import { StepActions } from './StepActions'
import { useComputerOwner } from './useComputerOwner'

import type { AgentDevice } from '../../api'
import type { ReactNode } from 'react'

/** One option card in Add agent: an icon, a title and what it does. */
export function Choice({
  icon,
  title,
  description,
  selected,
  disabled,
  onClick,
}: {
  icon: ReactNode
  title: string
  description: ReactNode
  selected?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={selected}
      className={clsx(
        'flex w-full items-start gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
        selected
          ? 'border-action-primary/70 bg-state-selected'
          : 'border-line-control hover:border-line-control hover:bg-state-hover',
      )}
    >
      <span className="mt-0.5 text-secondary">{icon}</span>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-main">{title}</span>
        <span className="mt-0.5 block text-[12px] text-tertiary">{description}</span>
      </span>
    </button>
  )
}

/** Add computer's first step: a computer rented from Nuphos or your own. */
export function AddAgentChoices({
  boxAvailable,
  footer,
  onCloud,
  onJoin,
  onCancel,
}: {
  boxAvailable: boolean
  footer: HTMLElement | null
  onCloud: () => void
  /** Connect your own machine: shows a one-time join command. */
  onJoin: () => void
  onCancel: () => void
}) {
  return (
    <div className="space-y-2">
      {boxAvailable && (
        <Choice
          icon={<Box className="h-4 w-4" />}
          title={t('Rent a computer from Nuphos')}
          description={RENTED_COMPUTER_DESCRIPTION}
          onClick={onCloud}
        />
      )}
      <Choice
        icon={<Laptop className="h-4 w-4" />}
        title={t('Your own computer')}
        description={t('A laptop or server you run, connected with a one-time command.')}
        onClick={onJoin}
      />
      <StepActions footer={footer} className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md px-3 py-1.5 text-[12.5px] text-secondary hover:bg-state-hover"
        >
          {t('Cancel')}
        </button>
      </StepActions>
    </div>
  )
}

/** A computer to add an account on, disabled while it cannot take one, with why. */
export function ComputerOption({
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
  // Out of date is only a warning: the backend refuses the few runtimes such a Nuphos cannot take.
  const ready = state === 'running'
  const resumable = device.box !== undefined && boxActions(state).resume
  let status = [
    BOX_BADGE[state].label,
    here && t('This computer'),
    owner?.name && t('Shared by {name}', { name: owner.name }),
  ]
    .filter(Boolean)
    .join(' · ')

  if (!device.box && !ready) status = t('Offline · open Nuphos on it')
  else if (outdated && ready) status = `${outdated.text} · ${outdated.hint}`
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
