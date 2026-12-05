import { useState } from 'react'

import { api } from '../../api'
import { RUNTIME_INSTANCES_CHANGED } from '../../hooks/useRuntimeInstances'
import { t } from '../../i18n'
import { pausedBoxLabel } from '../../lib/agentName'

import type { RuntimeInstance } from '../../types/runtime'

const POLL_MS = 2_000
/** How many times to look (three minutes) before the import stops waiting for the Box. */
const POLLS = 90

/**
 * Importing to a paused Box resumes it, as a send does in Bot chat: the resume is asked for
 * now (the same `wake` request sign-in uses), so the Box comes up while the ZIP is picked, and
 * `ready` waits for it. Null for any other agent. The Bot template dialog resumes the same way.
 */
export function resumeForImport(teamId: string, runtime: RuntimeInstance) {
  const box = pausedBoxLabel(runtime.local)

  if (box === null) return null
  const first = api.atlasGetRuntimeInstanceStatus(teamId, runtime.id, true)

  // A refusal (the vCPU limit) is reported by `ready`, once the ZIP is picked.
  first.catch(() => {})

  const ready = async () => {
    let status = await first
    let polls = POLLS

    while (!status.online) {
      if (--polls === 0)
        throw new Error(
          t('The computer has not resumed after 3 minutes. Try again or choose another runtime.'),
        )
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      status = await api.atlasGetRuntimeInstanceStatus(teamId, runtime.id, true)
    }
    window.dispatchEvent(new Event(RUNTIME_INSTANCES_CHANGED))
  }

  return { box, ready }
}

/** The ZIP being imported: kept until it previews, so a failed try is retried without a picker. */
export function useImportZip(teamId: string) {
  const [zip, setZip] = useState<Uint8Array | null>(null)
  const [starting, setStarting] = useState<string | null>(null)

  /** The ZIP to preview on `runtime` once it can take it; null when the pick is cancelled. */
  const take = async (runtime: RuntimeInstance) => {
    const resume = resumeForImport(teamId, runtime)
    const bytes = zip ?? (await api.agentPickBotImport())

    if (!bytes) return null
    setZip(bytes)
    if (resume) {
      setStarting(resume.box)
      try {
        await resume.ready()
      } finally {
        setStarting(null)
      }
    }

    return bytes
  }

  return { kept: zip !== null, starting, take, clear: () => setZip(null) }
}
