import clsx from 'clsx'
import { Loader2, Play, Plus } from 'lucide-react'
import { Fragment, useState } from 'react'

import { api } from '../../api'
import { LOCAL_AGENT_PROVIDERS } from '../../api/local-agent-providers'
import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { relativeTimeFromNow } from '../../components/agent/panel/textUtils'
import { Button } from '../../components/ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../../components/ui/menu'
import { toast } from '../../components/ui/toast'
import { useLocalRuntimeState } from '../../hooks/useLocalRuntimeState'
import { t } from '../../i18n'
import { agentProvider } from '../../types/runtime'

import { agentName, agentOffline, newAgentAction, ownSignIn } from './agentPresentation'
import { accessHint, machineLine, seenFrom } from './boxPresentation'
import { CustomAgentDialog } from './CustomAgentDialog'
import { PreviewTag } from './PreviewTag'
import { STATUS_DOT } from './runtimePresentation'

import type { AgentDevice } from '../../api'
import type { LocalAgentProvider } from '../../api/device-types'
import type { RuntimeInstance } from '../../types/runtime'

/** An agent's name, and why it is greyed out when it is. */
function tileLabel(agent: RuntimeInstance) {
  if (agentOffline(agent)) return `${agentName(agent)} · ${t('Offline')}`
  // Signed out after a sign-in, it stays on the card: its page is where it signs in again.
  if (agent.local?.signedIn === false) return `${agentName(agent)} · ${t('Sign in')}`

  return agentName(agent)
}

/** Open the same agent details panel as the usage table. */
export function AgentTile({ agent, onSelect }: { agent: RuntimeInstance; onSelect: () => void }) {
  const dimmed = agentOffline(agent) || agent.local?.signedIn === false
  const label = tileLabel(agent)

  return (
    <li className="shrink-0">
      <button
        type="button"
        title={label}
        aria-label={t('Open {label} details', { label })}
        onClick={onSelect}
        className={`flex h-8 w-8 items-center justify-center rounded-lg bg-state-selected transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-focus ${dimmed ? 'opacity-40 grayscale' : ''}`}
      >
        <AgentProviderIcon provider={agent.provider} className="h-4 w-4" />
      </button>
    </li>
  )
}

/** The agents past the card's two rows, each a click from the same details panel as its tile. */
export function MoreAgentsMenu({
  agents,
  onSelect,
}: {
  agents: RuntimeInstance[]
  onSelect: (runtimeId: string) => void
}) {
  const more = t('+{count} more', { count: agents.length })

  return (
    <Menu>
      <MenuTrigger
        aria-label={more}
        title={more}
        className="flex h-8 w-8 items-center justify-center rounded-lg bg-state-selected text-[11px] font-medium tabular-nums text-secondary transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        +{agents.length}
      </MenuTrigger>
      <MenuContent align="start">
        {agents.map((agent) => (
          <MenuItem
            key={agent.id}
            icon={<AgentProviderIcon provider={agent.provider} className="h-4 w-4" />}
            onClick={() => onSelect(agent.id)}
          >
            {tileLabel(agent)}
          </MenuItem>
        ))}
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

/** One short line after the status: the machine's kind, and when it was last seen if it is away. For a manager the
 * tooltip adds its UID and where it last reported from; Copy UID lives in its ⋯ menu. */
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
    device.access === 'manage'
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

/** Lists this computer's agent of a provider again, with the sign-in its own CLI has. */
const linkOwnSignIn = (provider: LocalAgentProvider) =>
  api
    .localRuntimeAdopt(provider)
    .catch((error) => toast.apiError(t("Could not use this computer's sign-in"), error))

/** Add an agent to a machine, sign in one it already has, or use this computer's own sign-in. */
export function NewAgentMenu({
  device,
  agents,
  busy,
  here,
  onAdd,
}: {
  device: AgentDevice
  agents: RuntimeInstance[]
  busy: boolean
  /** This is the computer the app runs on. */
  here: boolean
  onAdd: (provider: LocalAgentProvider) => void
}) {
  const [customOpen, setCustomOpen] = useState(false)
  const local = useLocalRuntimeState()

  // The custom ACP program is saved on this computer only, so only its own Desktop sets it.
  return (
    <>
      <Menu>
        <MenuTrigger
          aria-label={t('New runtime on {device}', { device: device.label })}
          title={t('New runtime')}
          render={<Button size="sm" variant="secondary" className="w-8 px-0" />}
        >
          <Plus className="h-3.5 w-3.5" />
        </MenuTrigger>
        <MenuContent align="start">
          {LOCAL_AGENT_PROVIDERS.filter((provider) => provider !== 'custom').map((provider) => {
            const action = newAgentAction(agents, provider)
            const { label, preview } = agentProvider(provider)

            const icon = <AgentProviderIcon provider={provider} className="h-4 w-4" />

            return (
              <Fragment key={provider}>
                <MenuItem disabled={busy} icon={icon} onClick={() => onAdd(provider)}>
                  {'create' in action ? label : t('Sign in to {provider}', { provider: label })}
                  {preview && <PreviewTag />}
                </MenuItem>
                {here && ownSignIn(local, provider) && (
                  <MenuItem
                    disabled={busy}
                    icon={icon}
                    onClick={() => void linkOwnSignIn(provider)}
                  >
                    {t("{provider} with this computer's sign-in", { provider: label })}
                  </MenuItem>
                )}
              </Fragment>
            )
          })}
          {here && (
            <MenuItem
              icon={<AgentProviderIcon provider="custom" className="h-4 w-4" />}
              onClick={() => setCustomOpen(true)}
            >
              {t('Custom ACP')}
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
      {customOpen && <CustomAgentDialog onClose={() => setCustomOpen(false)} />}
    </>
  )
}

/** For a manager: who besides the admins may use this Box. */
export function AccessHint({ device }: { device: AgentDevice }) {
  const hint = accessHint(device)

  return hint && <span className="truncate text-[11px] text-tertiary">· {hint}</span>
}

/** Sharing is the usual reason to open a computer's menu, so its row has its own button. */
export function ShareButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="h-6 shrink-0 rounded-md px-1.5 text-[12px] text-tertiary outline-none hover:bg-state-hover hover:text-main focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50"
    >
      {t('Share')}
    </button>
  )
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
