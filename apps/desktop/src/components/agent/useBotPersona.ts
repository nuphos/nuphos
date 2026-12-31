import { useEffect, useState } from 'react'

import { api } from '../../api'
import { t } from '../../i18n'
import { toast } from '../ui/toast'

import type { BotPersona, BotPersonaValue } from './BotPersonaField'

/**
 * Which personality a Bot's instructions carry, read from the backend while `active` (the page
 * that shows it is open), and a way to pick another: that rewrites only the personality section
 * of the instructions held by the dialog, and Save keeps the result.
 */
export function useBotPersona(
  teamId: string,
  active: boolean,
  instructions: string,
  setInstructions: (instructions: string) => void,
) {
  const [persona, setPersona] = useState<BotPersonaValue | null>(null)
  // Characters each personality would put past the instructions limit; absent or 0 fits.
  const [overBy, setOverBy] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    // Instructions edited by hand on another page may have changed it, so read it again here.
    if (!active) return
    let live = true

    async function read() {
      try {
        const result = await api.agentResolveBotPersona(instructions, undefined, teamId)

        if (live) {
          setPersona(result.current as BotPersonaValue | null)
          setOverBy(result.overBy ?? {})
        }
      } catch {
        // The field stays empty; the instructions themselves are still editable.
      }
    }

    // Waits for a pause in typing rather than sending the whole text on each keystroke.
    const timer = setTimeout(() => void read(), 500)

    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [active, instructions, teamId])

  async function choose(next: BotPersona) {
    setBusy(true)
    try {
      const result = await api.agentResolveBotPersona(instructions, next, teamId)

      if (result.instructions !== undefined) setInstructions(result.instructions)
      setPersona(next)
    } catch (error) {
      toast.apiError(t('Could not change the personality'), error)
    } finally {
      setBusy(false)
    }
  }

  return { persona, overBy, busy, choose }
}
