import { api } from '../../../api'
import { toast } from '../../../components/ui/toast'
import { t } from '../../../i18n'
import { rescanRuntimes } from './runtimeScan'

import type { LocalAgentProvider } from '../../../api'

/** Pick the command of a runtime installed where Nuphos does not look, then look again. */
export function locateAgent(provider: LocalAgentProvider) {
  return api
    .localRuntimeLocateAgent(provider)
    .then(async (found) => {
      if (found) await rescanRuntimes()
    })
    .catch(() =>
      toast.error(t('Could not use that file'), t('Pick the command the runtime installs.')),
    )
}
