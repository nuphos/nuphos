import { Check, X } from 'lucide-react'

import { t } from '../../i18n'

import { roleCapabilities } from './memberRows'

import type { TeamRole } from '../../types'

/** Where the selected role stops, so whoever invites can tell before sending (#6839). */
export function RoleCapabilityList({ role }: { role: TeamRole }) {
  const { can, cannot } = roleCapabilities(role)

  return (
    <div className="space-y-2 rounded-md border border-line-control bg-surface-sunken px-3 py-2.5">
      <CapabilityGroup title={t('Can')} items={can} allowed />
      {cannot.length > 0 && <CapabilityGroup title={t('Can’t')} items={cannot} allowed={false} />}
    </div>
  )
}

function CapabilityGroup({
  title,
  items,
  allowed,
}: {
  title: string
  items: string[]
  allowed: boolean
}) {
  const Icon = allowed ? Check : X

  return (
    <div>
      <div className="mb-1 text-[11.5px] font-medium text-tertiary">{title}</div>
      <ul className="space-y-0.5">
        {items.map((item) => (
          <li key={item} className="flex items-start gap-1.5 text-[12px] leading-snug">
            <Icon
              aria-hidden
              className={
                allowed
                  ? 'mt-0.5 h-3 w-3 shrink-0 text-status-success'
                  : 'mt-0.5 h-3 w-3 shrink-0 text-tertiary'
              }
              strokeWidth={2.2}
            />
            <span className={allowed ? 'text-secondary' : 'text-tertiary'}>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
