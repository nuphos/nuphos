import { RotateCw } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../../api'
import { Button } from '../../../components/ui/button'
import { t } from '../../../i18n'
import { InstallButton } from '../../settings/InstallAgentButton'

import { locateAgent } from './locateAgent'
import { rescanRuntimes } from './runtimeScan'

import type { LocalAgentProvider } from '../../../api'

/** The CLI may be installed but out of sight: a GUI app reads the login shell's PATH. */
export function MissingCli({ command }: { command: string }) {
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
export function MissingCliActions({ provider }: { provider: LocalAgentProvider }) {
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

  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="ghost" onClick={() => void locateAgent(provider)}>
        {t('Locate…')}
      </Button>
      <InstallButton provider={provider} />
      <Button size="sm" variant="ghost" disabled={checking} onClick={() => void check()}>
        <RotateCw strokeWidth={1.5} className="mr-1.5 h-3.5 w-3.5" />
        {t('Check again')}
      </Button>
    </div>
  )
}
