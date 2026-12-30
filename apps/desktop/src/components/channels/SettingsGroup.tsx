import { sectionClass } from '../agent/summary/ChatSummaryRows'

import type { ReactNode } from 'react'

/** A titled block, the same border and no fill as the other details sections. */
export function SettingsGroup({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: ReactNode
}) {
  return (
    <section aria-label={title} className={sectionClass}>
      <h3 className="text-[13px] font-medium text-main">{title}</h3>
      <div className="flex flex-col gap-1.5 pt-2">
        {children}
        {hint && <p className="text-[12px] leading-4 text-tertiary">{hint}</p>}
      </div>
    </section>
  )
}
