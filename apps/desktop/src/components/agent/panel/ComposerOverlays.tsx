import { AgentStatusBanner } from './ReadOnlyNotice'

import type { RuntimeControl } from './RuntimeSelector'
import type { ReactNode } from 'react'

/** Stack the reply and status overlays above the composer instead of letting them overlap. */
export function ComposerOverlays({
  aboveStatus,
  inFlow,
  readOnly,
  runtimeControl,
  hero,
  switchAgent,
  model,
}: {
  aboveStatus?: ReactNode
  inFlow?: boolean
  readOnly: boolean
  runtimeControl?: RuntimeControl
  hero: boolean
  switchAgent?: () => void
  /** The model the agent answers with, once known. */
  model?: string
}) {
  return (
    <div className={inFlow ? undefined : 'absolute inset-x-0 bottom-full'}>
      {aboveStatus}
      {!readOnly && runtimeControl && (
        <AgentStatusBanner
          control={runtimeControl}
          model={model}
          hero={hero}
          onSwitchAgent={switchAgent}
        />
      )}
    </div>
  )
}
