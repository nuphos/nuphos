import type { LocalRuntimeSummary } from './local-runtime-catalog'
import type { OpenAbProvider } from './runtime-provider'

export type RuntimeInstance = {
  id: string
  provider: OpenAbProvider
  label: string
  status: 'active' | 'disabled'
  kind: 'external' | 'development' | 'local'
  /** Set for `local`: one of the requesting user's own computers. */
  local?: LocalRuntimeSummary
  deletion?: { state: 'deleting'; error?: string }
  createdAt: string
}
