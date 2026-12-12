import clsx from 'clsx'

export type StatusDotTone = 'unread' | 'running' | 'warning' | 'danger'

const toneClasses: Record<StatusDotTone, string> = {
  // Something needs a look, waiting on the person or not: plain ink, never red.
  unread: 'bg-action-primary',
  running: 'bg-status-success',
  warning: 'bg-status-warning',
  danger: 'bg-status-danger',
}

/** A 6px state marker. `label` names the state for assistive technology and the hover title. */
export function StatusDot({
  id,
  tone,
  label,
  className,
}: {
  id?: string
  tone: StatusDotTone
  label: string
  className?: string
}) {
  return (
    <span
      id={id}
      role="img"
      aria-label={label}
      title={label}
      className={clsx('inline-block size-1.5 shrink-0 rounded-full', toneClasses[tone], className)}
    />
  )
}
