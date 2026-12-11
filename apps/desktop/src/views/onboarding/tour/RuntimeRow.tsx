import { useEffect, useState } from 'react'

import { api } from '../../../api'
import { AgentProviderIcon } from '../../../components/agent/panel/icons'
import { Button } from '../../../components/ui/button'
import { useLocalRuntimeState } from '../../../hooks/useLocalRuntimeState'
import { t } from '../../../i18n'
import { agentProvider } from '../../../types/runtime'
import { InstallButton } from '../../settings/InstallAgentButton'
import { PreviewTag } from '../../settings/PreviewTag'
import { RuntimeLoginDialog } from '../../settings/RuntimeLoginDialog'
import { useLocalAgentLogin } from '../../settings/useLocalAgentLogin'
import { SignInProgress } from '../setup/LocalAgentsStep'
import { rescanRuntimes } from '../setup/runtimeScan'
import { StatusPill } from '../setup/SetupChrome'

import { STATUS_TEXT } from './runtimeStatuses'

import type { CliLoginProvider, LocalAgentProvider } from '../../../api'
import type { RuntimeInstance } from '../../../types/runtime'
import type { LocalAgentStatus } from '../setup/agentSetup'
import type { ReactNode } from 'react'

/** One installed runtime: its state, and signing in from here when it needs that. */
export function RuntimeRow({
  provider,
  status,
}: {
  provider: LocalAgentProvider
  status: LocalAgentStatus
}) {
  if (status !== 'signed-out') return <RowLayout provider={provider} status={status} />
  if (provider === 'claude-code' || provider === 'codex')
    return <CliSignInRow provider={provider} />

  return <RuntimeSignInRow provider={provider} />
}

/**
 * The icon, name and state on one line, with the state's pill or, for one not signed in, its
 * Sign in button at the end of it. Anything under way during a sign-in goes below.
 */
function RowLayout({
  provider,
  status,
  action,
  below,
}: {
  provider: LocalAgentProvider
  status: LocalAgentStatus
  action?: ReactNode
  below?: ReactNode
}) {
  const { label, preview } = agentProvider(provider)

  return (
    <li className="tour-runtime-row space-y-2.5 px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-main">
          <AgentProviderIcon provider={provider} className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[13.5px] font-medium text-main">
            {label}
            {preview && <PreviewTag />}
          </p>
          <p className="text-[12px] text-tertiary">{STATUS_TEXT[status]()}</p>
        </div>
        {action ?? (status === 'signed-out' ? null : <StatusPill status={status} />)}
      </div>
      {below}
    </li>
  )
}

/** A runtime this computer does not have yet, with the installer that adds it. */
export function MissingRuntimeRow({ provider }: { provider: LocalAgentProvider }) {
  return (
    <RowLayout
      provider={provider}
      status="missing"
      action={
        <InstallButton
          provider={provider}
          short
          onDone={() => void rescanRuntimes().catch(() => null)}
        />
      }
    />
  )
}

/** Claude Code or Codex: their own CLI sign-in, started from the row. */
function CliSignInRow({ provider }: { provider: CliLoginProvider }) {
  const { login, busy, retry, start, cancel } = useLocalAgentLogin(provider, true)

  return (
    <RowLayout
      provider={provider}
      status="signed-out"
      action={
        !busy && (
          <Button size="sm" variant="secondary" className="shrink-0" onClick={() => void start()}>
            {retry ? t('Try again') : t('Sign in')}
          </Button>
        )
      }
      below={busy && <SignInProgress provider={provider} login={login} cancel={cancel} />}
    />
  )
}

/**
 * Any other runtime signs in through the runtime itself, as its card in Settings does, which
 * needs the workspace it is registered in. Before there is one, the row only says so.
 */
function RuntimeSignInRow({ provider }: { provider: LocalAgentProvider }) {
  const target = useSignInTarget(provider)
  const [open, setOpen] = useState(false)

  return (
    <>
      <RowLayout
        provider={provider}
        status="signed-out"
        action={
          target && (
            <Button
              size="sm"
              variant="secondary"
              className="shrink-0"
              onClick={() => setOpen(true)}
            >
              {t('Sign in')}
            </Button>
          )
        }
      />
      {open && target && (
        <RuntimeLoginDialog
          teamId={target.teamId}
          instance={target.instance}
          onClose={() => {
            setOpen(false)
            void rescanRuntimes().catch(() => null)
          }}
        />
      )}
    </>
  )
}

/** This computer's instance of `provider` in the workspace this account owns, once there is one. */
function useSignInTarget(provider: LocalAgentProvider) {
  const deviceId = useLocalRuntimeState()?.deviceId
  const [target, setTarget] = useState<{ teamId: string; instance: RuntimeInstance } | null>(null)

  useEffect(() => {
    if (!deviceId) return
    const run = { live: true }

    void (async () => {
      const team = (await api.atlasListTeams()).find((each) => each.isOwner)

      if (!team) return
      const instance = (await api.atlasListRuntimeInstances(team.id)).find(
        (each) => each.provider === provider && each.local?.deviceId === deviceId,
      )

      if (run.live && instance) setTarget({ teamId: team.id, instance })
    })().catch(() => null)

    return () => {
      run.live = false
    }
  }, [deviceId, provider])

  return target
}
