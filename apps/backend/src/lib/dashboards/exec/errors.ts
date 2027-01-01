import type { PanelSnapshotErrorKind } from '@/models'

export class PanelExecError extends Error {
  constructor(
    public kind: PanelSnapshotErrorKind,
    message: string,
    /** A transient runtime condition worth one more attempt. */
    public retryable = false,
    /** `warn` for a state only the computer's owner can change. */
    public level: 'warn' | 'error' = 'error',
  ) {
    super(message)
    this.name = 'PanelExecError'
  }
}
