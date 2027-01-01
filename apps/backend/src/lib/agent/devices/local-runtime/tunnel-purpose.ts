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
 * What an end-to-end encrypted team does without: files, screens and tabs, and the `control` a
 * terminal runs on. Everything else on `control` is over in a moment.
 */
export const UNSEALED: ReadonlySet<string> = new Set<TunnelPurpose>([
  'control',
  'file',
  'attachments',
  'vnc',
  'browserView',
])
