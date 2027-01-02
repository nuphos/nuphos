import clsx from 'clsx'
import { ChevronDown, Loader2, Play, Plus } from 'lucide-react'
import { useRef, useState } from 'react'

import {
  LOCAL_AGENT_PROVIDERS,
  WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS,
} from '../../api/local-agent-providers'
import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { relativeTimeFromNow } from '../../components/agent/panel/textUtils'
import { Button } from '../../components/ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../../components/ui/menu'
import { t } from '../../i18n'
import { awayWord } from '../../lib/agentName'
import { agentProvider } from '../../types/runtime'

import { agentDisplayName, agentOffline, agentsToSignIn } from './agentPresentation'
import { accessHint, machineLine, seenFrom } from './boxPresentation'
import { cliGroups } from './computerDetail'
import { CustomAgentDialog } from './CustomAgentDialog'
import { PreviewTag } from './PreviewTag'
import { STATUS_DOT } from './runtimePresentation'

import type { AgentDevice } from '../../api'
import type { LocalAgentProvider } from '../../api/device-types'
import type { RuntimeInstance } from '../../types/runtime'

/** An agent's name, and why it is greyed out when it is. */
function runtimeLabel(agent: RuntimeInstance) {
  if (agentOffline(agent)) return `${agentDisplayName(agent)} · ${awayWord(agent.local)}`
  // Listed while signed out only when its sign-in was refused: its page is where it signs in again.
  if (agent.local?.signedIn === false) return `${agentDisplayName(agent)} · ${t('Sign in')}`

  return agentDisplayName(agent)
}

const runtimeDimmed = (agent: RuntimeInstance) =>
  agentOffline(agent) || agent.local?.signedIn === false

/** How many CLIs' marks the button shows beside its count. */
const STACK = 3

/** The runtimes button and the + beside it: one quiet fill, so the two read as a pair. */
const DESK_BUTTON =
  'flex items-center rounded-lg bg-state-selected text-main transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-line-focus'

/** Every runtime on a computer behind one button, so each is read by its name, not only its CLI's
 * mark. A row opens the same details panel as the usage table. While the computer runs, a runtime
 * that is signed out or unavailable marks the closed button too. */
export function RuntimesMenu({
  agents,
  computer,
  running,
  onSelect,
}: {
  agents: RuntimeInstance[]
  computer: string
  running: boolean
  onSelect: (runtimeId: string) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const groups = cliGroups(agents)
  const count = agents.length === 1 ? t('1 runtime') : t('{n} runtimes', { n: agents.length })
  const attention = running && agents.some(runtimeDimmed)
  // The row goes away with the menu, so the panel gives focus back to the button instead.
  const open = (runtimeId: string) => {
    trigger.current?.focus()
    onSelect(runtimeId)
  }

  return (
    <Menu>
      <MenuTrigger
        ref={trigger}
        aria-label={[count, computer, attention && t('Needs attention')]
          .filter(Boolean)
          .join(' · ')}
        title={attention ? t('Needs attention') : undefined}
        className={`desk-runtimes font-medium tabular-nums ${DESK_BUTTON}`}
      >
        <span aria-hidden className="desk-runtimes-marks">
          {groups.slice(0, STACK).map(({ provider }) => (
            <AgentProviderIcon key={provider} provider={provider} className="h-3.5 w-3.5" />
          ))}
        </span>
        {count}
        <ChevronDown aria-hidden className="h-3 w-3 shrink-0 text-tertiary" />
        {attention && (
          <span aria-hidden className={`desk-runtimes-attention ${STATUS_DOT.attention}`} />
        )}
      </MenuTrigger>
      <MenuContent align="start" className="max-w-[320px]">
        {groups.flatMap(({ accounts }) =>
          accounts.map((agent) => (
            <MenuItem
              key={agent.id}
              icon={<AgentProviderIcon provider={agent.provider} className="h-4 w-4" />}
              className={runtimeDimmed(agent) ? 'opacity-60' : undefined}
              onClick={() => open(agent.id)}
            >
              {runtimeLabel(agent)}
            </MenuItem>
          )),
        )}
      </MenuContent>
    </Menu>
  )
}

/** Whose a teammate's own computer is, under its status. Never a Box, which is the team's. */
export function OwnerLine({
  device,
  owner,
}: {
  device: AgentDevice
  owner: { name: string | null } | null
}) {
  return (
    owner &&
    !device.box && (
      <p className="mt-0.5 truncate text-[11.5px] leading-4 text-tertiary">
        {owner.name ? t('Shared by {name}', { name: owner.name }) : t('Shared by a teammate')}
      </p>
    )
  )
}

/** The green dot before a running Box or a live reading. */
export function LiveDot() {
  return <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT.online}`} />
}

/** One short line after the status: the machine's kind, and when it was last seen if it is away. For anyone it is
 * shared with the tooltip adds its UID and where it last reported from; Copy UID lives in its ⋯ menu. */
/** `live`: the status beside it is this computer's own, so the backend's last sighting is left out. */
export function MachineLine({
  device,
  dim,
  live = false,
}: {
  device: AgentDevice
  dim: boolean
  live?: boolean
}) {
  const seen = seenFrom(device)
  const away =
    !live && device.lastSeenAt && !device.online ? relativeTimeFromNow(device.lastSeenAt) : null
  const line = away ? `${machineLine(device)} · ${away}` : machineLine(device)
  const details =
    device.access === 'manage' || device.access === 'use'
      ? [
          line,
          `UID ${device.deviceId}`,
          device.lastSeenAt && t('Last online {when}', { when: away ?? t('now') }),
          seen,
        ]
      : [line]

  return (
    <span
      className={clsx('truncate', dim && 'opacity-50')}
      title={details.filter(Boolean).join('\n')}
    >
      · {line}
    </span>
  )
}

/** Add an agent to a machine, or sign in one it already has. */
export function NewAgentMenu({
  teamId,
  device,
  agents,
  busy,
  here,
  onAdd,
  text = false,
}: {
  teamId: string
  device: AgentDevice
  agents: RuntimeInstance[]
  busy: boolean
  /** This is the computer the app runs on. */
  here: boolean
  /** Adds an agent of this provider, or signs in the one with this id. */
  onAdd: (provider: LocalAgentProvider, signIn?: string) => void
  /** A "+ New runtime" link instead of the plus button. */
  text?: boolean
}) {
  const [customOpen, setCustomOpen] = useState(false)
  // A computer runs one, set by its owner alone. From another computer it is only added.
  const custom =
    here || (device.access === 'owner' && !agents.some(({ provider }) => provider === 'custom'))

  return (
    <>
      <Menu>
        <MenuTrigger
          aria-label={t('New runtime on {device}', { device: device.label })}
          title={t('New runtime')}
          render={
            text ? (
              <button type="button" className="text-[12px] font-medium text-link" />
            ) : (
              <button type="button" className={`justify-center ${DESK_BUTTON}`} />
            )
          }
        >
          {text ? `+ ${t('New runtime')}` : <Plus className="h-3.5 w-3.5" />}
        </MenuTrigger>
        <MenuContent align="start">
          {LOCAL_AGENT_PROVIDERS.filter(
            (provider) =>
              provider !== 'custom' &&
              !(
                device.platform === 'win32' &&
                WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS.includes(provider)
              ),
          ).flatMap((provider) => {
            const signedOut = agentsToSignIn(agents, provider)
            const { label, preview } = agentProvider(provider)

            return (signedOut.length > 0 ? signedOut : [undefined]).map((agent) => (
              <MenuItem
                key={agent?.id ?? provider}
                disabled={busy}
                icon={<AgentProviderIcon provider={provider} className="h-4 w-4" />}
                onClick={() => onAdd(provider, agent?.id)}
              >
                {agent
                  ? t('Sign in to {provider}', {
                      // Its own name only where the provider's would not tell it apart.
                      provider: signedOut.length > 1 ? agentDisplayName(agent) : label,
                    })
                  : label}
                {preview && <PreviewTag />}
              </MenuItem>
            ))
          })}
          {custom && (
            <MenuItem
              icon={<AgentProviderIcon provider="custom" className="h-4 w-4" />}
              onClick={() => setCustomOpen(true)}
            >
              {t('Custom ACP')}
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
      {customOpen && (
        <CustomAgentDialog
          other={here ? undefined : { device, teamId }}
          onClose={() => setCustomOpen(false)}
        />
      )}
    </>
  )
}

/** For a manager: who besides the admins may use this Box. */
export function AccessHint({ device }: { device: AgentDevice }) {
  const hint = accessHint(device)

  return hint && <span className="truncate text-[11px] text-tertiary">· {hint}</span>
}

/** Wakes a paused or stopped cloud computer, for those who manage it. */
export function ResumeButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <div className="mt-2">
      <Button size="sm" variant="secondary" disabled={busy} onClick={onClick}>
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
        {busy ? t('Resuming…') : t('Resume')}
      </Button>
    </div>
  )
}
