import clsx from 'clsx'

import { Checkbox } from '../../components/ui/checkbox'
import { Tooltip } from '../../components/ui/tooltip'
import { t } from '../../i18n'

import { badge } from './styles'

import type { VaultDevice } from '../../types/vault'

function subtitle(device: VaultDevice, last: boolean) {
  if (device.state === 'pending') return t('Approve it under Devices to share with it')
  if (last) return t('Only computer · can’t be removed')

  return device.fingerprint
}

/** One computer in the list; the last one picked explains why it stays. */
export function VaultComputerRow({
  device,
  mine,
  checked,
  last,
  disabled,
  onToggle,
}: {
  device: VaultDevice
  mine: boolean
  checked: boolean
  last: boolean
  disabled: boolean
  onToggle: (checked: boolean) => void
}) {
  const isPending = device.state === 'pending'
  const row = (
    <label
      className={clsx(
        'flex items-center gap-2.5 rounded-md px-2 py-1.5',
        isPending && 'opacity-60',
        !isPending && !disabled && 'hover:bg-state-selected',
      )}
    >
      <Checkbox
        aria-label={device.name}
        checked={checked}
        disabled={(isPending && !checked) || last || disabled}
        onCheckedChange={onToggle}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-main">{device.name}</span>
        <span className={clsx('block text-[12px] text-tertiary', !isPending && 'truncate')}>
          {subtitle(device, last)}
        </span>
      </span>
      {mine && <span className={badge}>{t('This device')}</span>}
      {isPending && <span className={badge}>{t('Pending')}</span>}
    </label>
  )

  if (!last) return row

  return (
    <Tooltip
      content={t(
        'Each item stays shared with at least one computer. Add another before removing this one.',
      )}
      triggerClassName="block"
    >
      {row}
    </Tooltip>
  )
}
