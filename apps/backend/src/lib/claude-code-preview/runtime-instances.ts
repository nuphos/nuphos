import type { LocalRuntimeSummary } from './local-runtime-catalog'
import type { OpenAbProvider } from './runtime-provider'

export type RuntimeInstance = {
  id: string
  provider: OpenAbProvider
  label: string
  status: 'active'
  kind: 'development' | 'local'
  /** Set for `local`: one of the requesting user's own computers. */
  local?: LocalRuntimeSummary
  createdAt: string
}
