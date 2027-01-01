/** What a stream through a computer's tunnel is for. */
export type TunnelPurpose =
  | 'transport'
  | 'control'
  | 'exec'
  | 'upload'
  | 'download'
  | 'file'
  | 'attachments'
  | 'terminal'
  | 'cua'
  | 'browser'
  | 'browserView'
  | 'vnc'
  | 'instances'

/**
 * What closes when a team turns end-to-end encryption on: files, screens and tabs, and `control`,
 * which a terminal runs on. An agent's sign-in runs on `control` too, so one under way ends and is
 * started again; everything else there is over in a moment.
 */
export const UNSEALED: ReadonlySet<string> = new Set<TunnelPurpose>([
  'control',
  'file',
  'attachments',
  'vnc',
  'browserView',
])

/** The close reason of those streams. */
export const UNSEALED_REASON = 'This team is end-to-end encrypted now, so this was closed'
