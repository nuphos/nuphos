import { useEffect, useState } from 'react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { WorkspaceTabContext } from '../../hooks/useWorkspaceTab'
import { LocalTerminalView } from '../LocalTerminalView'

import type { RuntimeLogin } from './useRuntimeLogin'
import type { RuntimeInstance } from '../../types/runtime'

const TAB = { refreshKey: 0, pollTick: 0, isActive: true }

/** The terminal the Antigravity CLI's own sign-in runs in, started once main has prepared it. */
function Terminal({ instanceId }: { instanceId?: string | undefined }) {
  const id = `antigravity-login-${instanceId ?? 'own'}`
  const [prepared, setPrepared] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true

    api.localRuntimeAntigravityLoginTerminal(id, instanceId).then(
      () => live && setPrepared(true),
      (cause: unknown) => live && setError(cause instanceof Error ? cause.message : String(cause)),
    )

    return () => {
      live = false
      // The shell belongs to this sign-in, not to a tab that would close it.
      void api.localTerminalClose(id).catch(() => undefined)
    }
  }, [id, instanceId])

  if (error) return <p className="p-5 text-xs text-error">{error}</p>
  if (!prepared) return null

  return (
    <div className="h-80 border-y border-line-control/60">
      <WorkspaceTabContext.Provider value={{ ...TAB, tabId: id }}>
        <LocalTerminalView />
      </WorkspaceTabContext.Provider>
    </div>
  )
}

/** Signing in with the CLI's own wizard: its terminal, then a look at whether the runtime found the token. */
export function AntigravityTerminal({
  instance,
  state,
  onBack,
  onSignedIn,
}: {
  instance: RuntimeInstance
  state: RuntimeLogin
  onBack: () => void
  onSignedIn: () => void
}) {
  const instanceId = instance.local?.instanceId

  /** The CLI keeps its token in the runtime's home; reading the state again finds it there. */
  async function check() {
    const { agents, instances } = await api.localRuntimeRefresh()
    const agent = instanceId
      ? instances?.find((one) => one.instanceId === instanceId)
      : agents.antigravity

    if (agent?.cli?.installed && agent.cli.loggedIn === true) onSignedIn()
    else
      toast.error(t('Not signed in yet'), t('Finish the wizard in the terminal, then check again.'))
  }

  return (
    <div>
      <Terminal instanceId={instanceId} />
      <div className="flex gap-2 p-5">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            onBack()
            state.restart()
          }}
        >
          {t('Back')}
        </Button>
        <span className="flex-1" />
        <Button size="sm" onClick={() => void check()}>
          {t('Check sign-in')}
        </Button>
      </div>
    </div>
  )
}
