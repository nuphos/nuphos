import clsx from 'clsx'
import { ChevronDown, Plus, Settings2 } from 'lucide-react'
import { useState } from 'react'

import { useAgentUpdates } from '../../../hooks/useAgentUpdates'
import { useThisComputer } from '../../../hooks/useThisComputer'
import { t } from '../../../i18n'
import { agentName } from '../../../lib/agentName'
import { agentProvider } from '../../../types/runtime'
import { AddAccountDialog } from '../../../views/settings/AddAccountDialog'
import { RuntimeUsageBar } from '../../../views/settings/RuntimeUsageBar'
import { useAgentDevices } from '../../../views/settings/useAgentDevices'
import { fieldClass } from '../../ui/input-group'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../../ui/menu'
import { SummaryMenuNote, SummaryMenuRow } from '../summary/ChatSummaryRows'

import { AgentProviderIcon } from './icons'
import { RuntimeMoveConfirm } from './RuntimeMoveConfirm'
import { selectedAgentReachability } from './runtimeControlSignOut'
import { selectorBoxes } from './selectorBoxes'
import { SelectorBoxMenu } from './SelectorBoxMenu'
import { threadRuntimeName } from './threadBadges'
import { usePickerFixes } from './usePickerFixes'

import type { AgentDevice } from '../../../api/device-types'
import type { RuntimeInstance, RuntimeQuota } from '../../../types/runtime'
import type { ReactElement, ReactNode } from 'react'

export type RuntimeControl = {
  /** Lets the selector ask each agent whether an update is available. */
  teamId?: string
  /** A team agent's update can be started from the list: the viewer administers the team. */
  canUpdateTeamAgents?: boolean
  value: {
    id?: string
    provider: RuntimeInstance['provider']
    label: string
    status?: RuntimeInstance['status']
  } | null
  options?: RuntimeInstance[]
  /** The open conversation: a teammate's computer may still be asking its owner about it. */
  sessionId?: string
  /** Provider usage per runtime id, for the trigger and the list. */
  quotas?: ReadonlyMap<string, RuntimeQuota>
  /** The model the selected agent answers with, once known: its usage is the one shown, and a
   *  Box's free one is warned about. */
  model?: string
  /** Picks the agent: the one a new conversation starts on, or — for an open
   *  conversation — the one it moves to. Absent, the list still shows each agent's
   *  state and fixes, with nothing to pick. */
  onSelect?: (runtimeId: string, access?: AgentDevice['access']) => void
  /** Nothing can be picked right now: a move is in flight. A running turn does not block one (#4619). */
  selectDisabled?: boolean
  /** The runtime this conversation is bound to is disabled or gone. */
  unavailable?: boolean
  /** A Bot's own last reply that failed (#7045); pickRuntime: its button opens this list. */
  offlineAgent?: {
    kind: 'failed'
    text: string
    action: { label: string; run: () => void } | null
    pickRuntime?: boolean
  }
  /** The composer only reports on the agent; it is picked elsewhere, as a Bot's in its details. */
  statusOnly?: boolean
  loading?: boolean
  error?: string | null
  onSettings?: () => void
  /** New conversation, and the team has no agent to run: sending sets one up, the draft waits. */
  onConnectAgent?: () => void
  /** A pick that needs the user's go-ahead before it takes effect. */
  confirm?: {
    title: string
    description: string
    sharedComputerDocs?: boolean
    confirmLabel: string
    onConfirm: () => void
    onCancel: () => void
  }
}

const AGENT_DOT = {
  ready: { color: 'bg-success', label: t('Computer online · runtime ready') },
  signIn: { color: 'bg-status-attention', label: t('Computer online · runtime needs sign-in') },
  offline: { color: 'bg-error', label: t('Computer offline') },
} as const

export function RuntimeSelector({
  menuOpen,
  onMenuOpenChange,
  teamId,
  canUpdateTeamAgents,
  value,
  options = [],
  quotas,
  model,
  onSelect,
  selectDisabled,
  unavailable,
  loading,
  error,
  onSettings,
  sessionId,
  confirm,
  hero = false,
  emptyLabel,
  onClear,
  asRow,
  rowFooter,
  asField,
  trigger,
}: RuntimeControl & {
  /** Lets the composer open the list, e.g. from the agent-status banner. */
  menuOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
  /** Sized like the hero composer's other controls; compact otherwise. */
  hero?: boolean
  /** Shown when no agent is chosen, in place of "Choose runtime". */
  emptyLabel?: string
  /** Offers a first item that clears the choice, labelled with emptyLabel. */
  onClear?: () => void
  /** A row of a details panel, opening the list under it, instead of a composer chip. */
  asRow?: boolean
  /** Under the row, inside its button: lit and opened with it. */
  rowFooter?: ReactNode
  /** A full-width form field, boxed like the other inputs of a dialog, instead of a composer chip. Its list opens below. */
  asField?: boolean
  trigger?: ReactElement
}) {
  const owner = useThisComputer()
  const selected = value?.id ? options.find((instance) => instance.id === value.id) : undefined
  const [internalOpen, setInternalOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const addable = teamId && onSelect && !selectDisabled
  // An open conversation stays where it is: picking is what moves it.
  const added = sessionId ? undefined : onSelect
  const open = menuOpen ?? internalOpen
  const setOpen = (next: boolean) => {
    setInternalOpen(next)
    onMenuOpenChange?.(next)
  }
  const devices = useAgentDevices(() => 5_000, teamId, {
    metrics: true,
    enabled: open && Boolean(teamId),
    teamId,
  })
  // The list the menu closed with, shown again on opening until the next one arrives.
  const [closedList, setClosedList] = useState(devices.list)

  if (!open && closedList !== devices.list) setClosedList(devices.list)
  // On the list or a submenu opened from it (React counts both), its meters stay as they are.
  const [pointerOn, setPointerOn] = useState(false)

  if (!open && pointerOn) setPointerOn(false)
  const groups = selectorBoxes(options, devices.list?.devices)
  const label = value
    ? agentName(selected ?? { ...(value.id ? { id: value.id } : {}), label: value.label }, owner)
    : loading
      ? t('Loading runtimes…')
      : (emptyLabel ?? t('Choose runtime'))
  const updates = useAgentUpdates(teamId, options)
  const { fixes, dialogs } = usePickerFixes({
    teamId,
    isTeamAdmin: Boolean(canUpdateTeamAgents),
    open,
    closeMenu: () => setOpen(false),
    onSettings,
    sessionId,
  })
  const reachability = selectedAgentReachability({ value, options })
  const dot = reachability ? AGENT_DOT[reachability] : null
  const content = (
    <>
      <AgentProviderIcon provider={value?.provider} className="h-3.5 w-3.5 shrink-0" />
      {loading && !value ? (
        <span
          aria-label={t('Loading runtime')}
          role="status"
          className="h-3 w-16 rounded bg-state-selected animate-pulse motion-reduce:animate-none"
        />
      ) : (
        <span className={clsx('min-w-0 truncate', asField ? 'flex-1 text-left' : 'max-w-40')}>
          {label}
        </span>
      )}
      {value?.id && !asRow && <RuntimeUsageBar quota={quotas?.get(value.id)} model={model} chip />}
      {dot && (
        <span
          role="img"
          aria-label={dot.label}
          title={dot.label}
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot.color}`}
        />
      )}
      {unavailable && <span className="shrink-0 text-status-warning">· {t('Unavailable')}</span>}
    </>
  )
  const title = value ? `${label} · ${agentProvider(value.provider).label}` : label
  const classes = asField
    ? clsx(fieldClass, 'flex h-9 min-w-0 items-center gap-1.5 overflow-hidden')
    : clsx(
        hero ? 'h-8 px-2.5' : 'h-7 px-2',
        'flex min-w-0 max-w-fit grow basis-24 items-center gap-1.5 overflow-hidden rounded-full text-[12px] text-secondary',
      )

  return (
    <>
      {dialogs}
      {adding && teamId && (
        <AddAccountDialog teamId={teamId} onClose={() => setAdding(false)} onAdded={added} />
      )}
      <RuntimeMoveConfirm confirm={confirm} />
      <Menu open={open} onOpenChange={setOpen}>
        {trigger ? (
          <MenuTrigger data-keep="" render={trigger} />
        ) : asRow ? (
          <SummaryMenuRow
            aria-label={t('Runtime: {label}', { label })}
            title={title}
            icon={<AgentProviderIcon provider={value?.provider} className="size-3.5" />}
            label={t('Runtime')}
            footer={rowFooter}
            note={
              <SummaryMenuNote>
                {(value && threadRuntimeName(value.provider, label)) ?? label}
                {unavailable && ` · ${t('Unavailable')}`}
              </SummaryMenuNote>
            }
          />
        ) : (
          <MenuTrigger
            data-keep=""
            aria-label={t('Runtime: {label}', { label })}
            title={title}
            className={clsx(
              classes,
              'transition-colors hover:bg-state-hover',
              !asField && 'hover:text-main',
            )}
          >
            {content}
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
          </MenuTrigger>
        )}
        <MenuContent
          side={asRow || asField ? 'bottom' : 'top'}
          align={asField ? 'start' : 'end'}
          className={asField ? 'w-[var(--anchor-width)] min-w-72' : 'w-72'}
        >
          {error && <p className="px-2 py-2 text-xs text-error">{error}</p>}
          {!loading && !error && groups.length === 0 && (
            <p className="px-2 py-2 text-xs text-tertiary">
              {t('Connect a runtime in Settings → Computers to get started.')}
            </p>
          )}
          <div
            className="max-h-96 overflow-auto"
            onPointerEnter={() => setPointerOn(true)}
            onPointerLeave={() => setPointerOn(false)}
          >
            {onClear && (
              <MenuItem disabled={selectDisabled} onClick={onClear}>
                {emptyLabel ?? t('None')}
              </MenuItem>
            )}
            {groups.map((group) => (
              <SelectorBoxMenu
                key={group.id}
                group={group}
                selectedId={value?.id}
                metricsUnavailable={devices.error}
                metricsLeftOver={devices.list === closedList}
                metricsHeld={pointerOn}
                quotas={quotas}
                updates={updates}
                fixes={fixes}
                selectDisabled={selectDisabled}
                onSelect={onSelect}
              />
            ))}
          </div>
          {(addable || onSettings) && (
            <>
              {groups.length > 0 && <MenuSeparator />}
              {addable && (
                <MenuItem icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAdding(true)}>
                  {t('Add account…')}
                </MenuItem>
              )}
              {onSettings && (
                <MenuItem icon={<Settings2 className="h-3.5 w-3.5" />} onClick={onSettings}>
                  {t('Manage computers and runtimes')}
                </MenuItem>
              )}
            </>
          )}
        </MenuContent>
      </Menu>
    </>
  )
}
