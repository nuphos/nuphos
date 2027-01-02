import type { PanelOutput } from './panelOutput'

/** Why a panel that still exists has nothing to draw. */
export type EmptyReason = 'running' | 'failed' | 'never_run' | 'no_output'

export type PanelCardBody =
  | { kind: 'loading' }
  /** The panel or its Board was deleted; the pin can never show anything again. */
  | { kind: 'gone' }
  | { kind: 'unreachable' }
  | { kind: 'output'; output: PanelOutput }
  | { kind: 'empty'; reason: EmptyReason }
