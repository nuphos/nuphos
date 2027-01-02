import type { ReactNode } from 'react'

/** The sidebar's small icon button, as a project row's actions and Dismiss all. */
export const iconButton =
  'inline-flex h-5 w-5 items-center justify-center rounded text-tertiary hover:bg-[var(--sidebar-overlay-hover)] hover:text-secondary'

/** The "+" at the end of the sidebar's header. */
export const addTriggerClass =
  'titlebar-no-drag flex size-7 shrink-0 items-center justify-center rounded-md text-tertiary hover:bg-[var(--sidebar-overlay-hover)] hover:text-secondary'

export function RowButton({
  label,
  onPress,
  children,
}: {
  label: string
  onPress: () => void
  children: ReactNode
}) {
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={label}
      title={label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        onPress()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        onPress()
      }}
      className={iconButton}
    >
      {children}
    </span>
  )
}
