import { Box, ExternalLink, Loader2, RotateCw } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../../api'
import { ClaudeIcon, CodexIcon } from '../../../components/agent/panel/icons'
import { Button } from '../../../components/ui/button'
import { toast } from '../../../components/ui/toast'
import { useLocalRuntimeState } from '../../../hooks/useLocalRuntimeState'
import { t } from '../../../i18n'
import { isMac } from '../../../lib/platform'
import { ownSignIn } from '../../settings/agentPresentation'
import { RENTED_COMPUTER_DESCRIPTION } from '../../settings/boxCreatePresentation'
import { ClaudeSignInCode } from '../../settings/ClaudeSignInCode'
import { InstallButton } from '../../settings/InstallAgentButton'
import { useAgentDevices } from '../../settings/useAgentDevices'
import { useLocalAgentLogin } from '../../settings/useLocalAgentLogin'

import {
  LOCAL_AGENT_INFO,
  LOCAL_SETUP_PROVIDERS,
  setupAgentStatus,
  readyLocalAgents,
} from './agentSetup'
import { openCloudComputer } from './agentSetupStore'
import { rescanRuntimes, useScannedRuntimes } from './runtimeScan'
import { SetupScreen, StatusPill } from './SetupChrome'

import type { CliLoginProvider, LocalAgentProvider } from '../../../api'

const ICON = { 'claude-code': ClaudeIcon, codex: CodexIcon } as const

/** Sign-in inside the card: start it, then follow the browser step until the CLI reports back. */
export function InlineSignIn({ provider }: { provider: CliLoginProvider }) {
  const { login, busy, retry, start, cancel } = useLocalAgentLogin(provider, true)

  if (!busy)
    return (
      <Button size="sm" onClick={() => void start()}>
        {retry ? t('Try again') : t('Sign in')}
      </Button>
    )

  return <SignInProgress provider={provider} login={login} cancel={cancel} />
}

/** A sign-in under way: what the browser is waiting for, its code, and a way out. */
export function SignInProgress({
  provider,
  login,
  cancel,
}: Pick<ReturnType<typeof useLocalAgentLogin>, 'login' | 'cancel'> & {
  provider: CliLoginProvider
}) {
  const [codePre, codePost = ''] = t('Enter this one-time code: {code}').split('{code}')

  return (
    <div className="w-full space-y-2 text-[12.5px] text-secondary" role="status" aria-live="polite">
      <p className="flex items-center gap-2">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {login?.state === 'checking'
          ? t('Verifying your sign-in…')
          : t('Finish signing in in your browser…')}
      </p>
      {login?.userCode && (
        <p>
          {codePre}
          <code className="select-all font-semibold text-main">{login.userCode}</code>
          {codePost}
        </p>
      )}
      {provider === 'claude-code' && login?.state === 'waiting' && login.url && (
        <ClaudeSignInCode key={login.url} />
      )}
      <div className="flex items-center gap-3">
        {login?.url && (
          <a
            href={login.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-secondary underline"
          >
            {t('Open the sign-in page')}
          </a>
        )}
        <Button size="sm" variant="ghost" onClick={() => void cancel()}>
          {t('Cancel')}
        </Button>
      </div>
    </div>
  )
}

/** The CLI may be installed but out of sight: a GUI app reads the login shell's PATH. */
function MissingCli({ command }: { command: string }) {
  const [pre, post = ''] = t(
    'Nuphos couldn’t find {command} on this computer. If it’s installed, add it to your login shell’s PATH, then reopen Nuphos.',
  ).split('{command}')

  return (
    <p className="text-[12.5px] leading-snug text-secondary">
      {pre}
      <code className="font-mono">{command}</code>
      {post}
    </p>
  )
}

/** Install it from here, point at a copy installed where Nuphos does not look, or look again. */
function MissingCliActions({ provider }: { provider: LocalAgentProvider }) {
  const [checking, setChecking] = useState(false)

  async function check() {
    setChecking(true)
    try {
      await Promise.all([api.localRuntimeRefresh(), rescanRuntimes()])
    } catch {
      // The state push is the answer; a failed look leaves the card as it is.
    } finally {
      setChecking(false)
    }
  }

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
    <div className="flex items-center gap-2">
      <InstallButton provider={provider} />
      <Button size="sm" variant="ghost" onClick={locate}>
        {t('Locate…')}
      </Button>
      <Button size="sm" variant="ghost" disabled={checking} onClick={() => void check()}>
        <RotateCw strokeWidth={1.5} className="mr-1.5 h-3.5 w-3.5" />
        {t('Check again')}
      </Button>
    </div>
  )
}

function LocalAgentSetupCard({
  provider,
  scanned,
  plain,
}: {
  provider: CliLoginProvider
  scanned: readonly string[] | null
  plain: boolean
}) {
  const state = useLocalRuntimeState()
  const status = setupAgentStatus(state, provider, scanned)
  const { name, installUrl, command } = LOCAL_AGENT_INFO[provider]
  const Icon = ICON[provider]

  return (
    <div
      className={
        plain
          ? 'space-y-2.5 py-3 text-left'
          : 'space-y-3 rounded-xl border border-line-control bg-surface-sheet px-4 py-3.5'
      }
    >
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-surface-sunken text-main">
          <Icon className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium text-main">{name}</p>
          <p className="text-[12px] text-tertiary">
            {status === 'ready' && t('Signed in and ready to use')}
            {status === 'checking' && t('Checking installation and sign-in…')}
            {status === 'signed-out' && t('Sign in to use your subscription')}
            {status === 'missing' && t('Install this runtime to get started')}
            {status === 'found' && t('Installed. Development builds don’t check sign-in.')}
            {status === 'unavailable' && t('Local runtime detection is unavailable')}
          </p>
        </div>
        <StatusPill status={status} />
      </div>
      {status === 'signed-out' && <InlineSignIn provider={provider} />}
      {status === 'missing' && <MissingCli command={command} />}
      {status === 'missing' && <MissingCliActions provider={provider} />}
      {status === 'missing' && (
        <a
          href={installUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-[12.5px] text-secondary hover:underline"
        >
          {t('How to install')} <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </div>
  )
}

export function LocalAgentsStep({
  teamId,
  onContinue,
  onCloud,
}: {
  teamId?: string
  onContinue: () => void
  onCloud?: () => void
}) {
  const state = useLocalRuntimeState()
  const ready = readyLocalAgents(state).length > 0
  const checking = LOCAL_SETUP_PROVIDERS.some(
    (provider) => setupAgentStatus(state, provider) === 'checking',
  )
  const importSignInsAndContinue = () => {
    for (const provider of LOCAL_SETUP_PROVIDERS)
      if (ownSignIn(state, provider)) void api.localRuntimeAdopt(provider).catch(() => {})
    onContinue()
  }
  let continueLabel = t('Set up later')

  if (ready) continueLabel = t('Continue')
  else if (checking) continueLabel = t('Checking runtimes…')

  return (
    <SetupScreen
      step={1}
      title={isMac ? t('Connect runtimes on this Mac') : t('Connect runtimes on this computer')}
      subtitle={
        isMac
          ? t(
              'Use Claude Code or Codex with the subscriptions you already have. Here’s what we found on this Mac.',
            )
          : t(
              'Use Claude Code or Codex with the subscriptions you already have. Here’s what we found on this computer.',
            )
      }
      hint={t('You can connect more runtimes later on the Runtimes page.')}
      actions={
        <>
          {checking && !ready && (
            <Button variant="ghost" onClick={onContinue}>
              {t('Set up later')}
            </Button>
          )}
          <Button onClick={importSignInsAndContinue} disabled={checking && !ready}>
            {continueLabel}
          </Button>
        </>
      }
    >
      <LocalAgentSetupCards teamId={teamId} onCloud={onCloud} />
    </SetupScreen>
  )
}

/**
 * The same account cards, usable in-place without the onboarding screen. With a team its
 * admins may rent a computer from Nuphos there instead; `onCloud` closes what the cards sit in.
 * `plain` draws them as rows, under the onboarding's picture of this computer.
 */
export function LocalAgentSetupCards({
  teamId,
  onCloud,
  plain = false,
}: { teamId?: string; onCloud?: () => void; plain?: boolean } = {}) {
  const state = useLocalRuntimeState()
  const scanned = useScannedRuntimes(Boolean(state?.detectionDisabled))
  const devices = useAgentDevices(() => 0, teamId ?? '', {
    teamId,
    enabled: Boolean(teamId),
  }).list

  return (
    <div className={plain ? 'divide-y divide-line-control/70' : 'space-y-3'}>
      {state?.detectionDisabled && !scanned && (
        <p
          role="status"
          className="rounded-lg bg-state-selected px-4 py-3 text-[12.5px] leading-5 text-secondary"
        >
          {t(
            'Local runtimes are disabled in development builds connected to Nuphos Cloud. This keeps the installed app’s connection active. You can continue to preview onboarding.',
          )}
        </p>
      )}
      {LOCAL_SETUP_PROVIDERS.map((provider) => (
        <LocalAgentSetupCard key={provider} provider={provider} scanned={scanned} plain={plain} />
      ))}
      {teamId && devices?.boxAvailable && devices.canCreateBox && (
        // Drawn as this list's rows, a little apart: not on this computer.
        <button
          type="button"
          onClick={() => {
            onCloud?.()
            openCloudComputer(teamId)
          }}
          className="!mt-5 flex w-full items-center gap-3 rounded-xl border border-line-control bg-surface-sheet px-4 py-3.5 text-left transition-colors hover:bg-state-hover"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-main">
            <Box className="h-5 w-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-medium text-main">
              {t('Rent a computer from Nuphos')}
            </span>
            <span className="block text-[12px] text-tertiary">{RENTED_COMPUTER_DESCRIPTION}</span>
          </span>
        </button>
      )}
    </div>
  )
}
