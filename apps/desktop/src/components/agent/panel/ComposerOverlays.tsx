import { currentModel } from './creditNotice'
import { AgentStatusBanner } from './ReadOnlyNotice'

import type { RuntimeControl } from './RuntimeSelector'
import type { SessionConfigState } from '../../../api/session-config-types'
import type { ReactNode } from 'react'

/** Stack the reply and status overlays above the composer instead of letting them overlap. */
export function ComposerOverlays({
  aboveStatus,
  inFlow,
  readOnly,
  runtimeControl,
  hero,
  switchAgent,
  modelControl,
}: {
  aboveStatus?: ReactNode
  inFlow?: boolean
  readOnly: boolean
  runtimeControl?: RuntimeControl
  hero: boolean
  switchAgent?: () => void
  /** An open conversation's settings; a new chat's model comes with its `runtimeControl`. */
  modelControl?: { data?: SessionConfigState }
}) {
  const model = runtimeControl?.model ?? currentModel(modelControl?.data)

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
