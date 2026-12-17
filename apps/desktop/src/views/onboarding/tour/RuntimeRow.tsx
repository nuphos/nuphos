import { useState } from 'react'

import { api } from '../../../api'
import { AgentProviderIcon } from '../../../components/agent/panel/icons'
import { Button } from '../../../components/ui/button'
import { toast } from '../../../components/ui/toast'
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
  if (status !== 'signed-out' && status !== 'unknown')
    return <RowLayout provider={provider} status={status} />
  if (provider === 'claude-code' || provider === 'codex')
    return <CliSignInRow provider={provider} />

  return <RuntimeSignInRow provider={provider} unknown={status === 'unknown'} />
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

/** Asks the runtime again, for a check that got no answer. */
function CheckAgainButton() {
  const [busy, setBusy] = useState(false)
  const check = () => {
    setBusy(true)
    void api
      .localRuntimeRefresh()
      .catch(() => null)
      .finally(() => setBusy(false))
  }

  return (
    <Button size="sm" variant="secondary" className="shrink-0" disabled={busy} onClick={check}>
      {t('Check again')}
    </Button>
  )
}

/** A runtime this computer does not have yet: the installer that adds it, or the file of one installed where Nuphos does not look. */
export function MissingRuntimeRow({ provider }: { provider: LocalAgentProvider }) {
  const locate = () =>
    void api
      .localRuntimeLocateAgent(provider)
      .then(async (found) => {
        if (found) await rescanRuntimes()
      })
      .catch(() =>
        toast.error(t('Could not use that file'), t('Pick the command the runtime installs.')),
      )

  return (
    <RowLayout
      provider={provider}
      status="missing"
      action={
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="ghost" onClick={locate}>
            {t('Locate…')}
          </Button>
          <InstallButton
            provider={provider}
            short
            onDone={() => void rescanRuntimes().catch(() => null)}
          />
        </div>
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
 * needs the workspace it is registered in. A new account may not have that yet when the page
 * opens, so Sign in looks it up when pressed, and says where to go when there still is none.
 */
function RuntimeSignInRow({
  provider,
  unknown = false,
}: {
  provider: LocalAgentProvider
  /** The sign-in check got no answer: Sign in stays, as the check may never answer. */
  unknown?: boolean
}) {
  const findTarget = useSignInTarget(provider)
  const [target, setTarget] = useState<SignInTarget | null>(null)
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState(false)

  const signIn = async () => {
    setBusy(true)
    setMissing(false)
    const found = await findTarget().catch(() => null)

    setBusy(false)
    if (found) setTarget(found)
    else setMissing(true)
  }

  return (
    <>
      <RowLayout
        provider={provider}
        status={unknown ? 'unknown' : 'signed-out'}
        action={
          <div className="flex shrink-0 gap-2">
            {unknown && <CheckAgainButton />}
            <Button
              size="sm"
              variant="secondary"
              className="shrink-0"
              disabled={busy}
              onClick={() => void signIn()}
            >
              {missing ? t('Try again') : t('Sign in')}
            </Button>
          </div>
        }
        below={
          missing && (
            <p className="text-[12px] text-tertiary">
              {t('Connect or enable a runtime in Settings → Computers.')}
            </p>
          )
        }
      />
      {target && (
        <RuntimeLoginDialog
          teamId={target.teamId}
          instance={target.instance}
          onClose={() => {
            setTarget(null)
            void rescanRuntimes().catch(() => null)
          }}
        />
      )}
    </>
  )
}

type SignInTarget = { teamId: string; instance: RuntimeInstance }

/**
 * Looks up this computer's instance of `provider` in the workspace this account owns. It is
 * looked up on demand rather than once on mount, as the workspace or the instance may only
 * appear after the page has opened.
 */
function useSignInTarget(provider: LocalAgentProvider) {
  const deviceId = useLocalRuntimeState()?.deviceId

  return async (): Promise<SignInTarget | null> => {
    if (!deviceId) return null
    const team = (await api.atlasListTeams()).find((each) => each.isOwner)

    if (!team) return null
    const instance = (await api.atlasListRuntimeInstances(team.id)).find(
      (each) => each.provider === provider && each.local?.deviceId === deviceId,
    )

    return instance ? { teamId: team.id, instance } : null
  }
}
