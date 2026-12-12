import clsx from 'clsx'
import { ChevronRight, Laptop, Loader2, Shield, X } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../../i18n'
import { usePersonalCredentialsQuery } from '../../../lib/query/account'
import { Menu, MenuCheckboxItem, MenuContent, MenuTrigger } from '../../ui/menu'
import { Switch } from '../../ui/Switch'
import { SummaryMenuRow } from '../summary/ChatSummaryRows'

import { expandAll, setAll, withoutAll } from './allSelection'
import { allCredentialAccess, emptyCredentialAccess } from './credentialAccess'
import { buildDeviceCredentialSections, selectAllDevices, shownDevices } from './credentialSections'
import { countSelectedCredentials, countTotalCredentials } from './credentialSelectorButtonCounts'
import { useCredentialSections } from './credentialSelectorButtonHooks'
import { CredentialSelectorSectionList } from './credentialSelectorButtonSections'
import { personalRows, setAllPersonal } from './personalIdentity'

import type { CredentialSelectorControl } from './credentialSections'

type SelectorProps = CredentialSelectorControl & {
  hero: boolean
  positionerClassName?: string
  /** Offer the member's Personal Credentials as an identity per provider (composer only). */
  personalIdentity?: boolean
  /** Two rows of a details panel, each opening its picker under it, instead of composer chips. */
  asRow?: boolean
}

export function CredentialSelectorButton(props: SelectorProps) {
  return (
    <>
      <SelectionButton {...props} devices={false} />
      <SelectionButton {...props} devices />
    </>
  )
}

function SelectionButton({
  options,
  value: stored,
  saving,
  unseen,
  onOpen,
  onChange: save,
  hero,
  positionerClassName,
  personalIdentity,
  asRow,
  devices,
}: SelectorProps & { devices: boolean }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const flag = devices ? 'allDevices' : 'allCredentials'
  const all = Boolean(stored[flag])
  const value = expandAll(stored, options)
  const onChange = (next: typeof value) => save(withoutAll(next, flag))
  const personal =
    usePersonalCredentialsQuery(Boolean(personalIdentity) && !devices && menuOpen).data ?? null
  const listedDevices = shownDevices(options.devices, value.deviceIds)
  // The member's own GitHub / Linear rows count like the credentials beside them.
  const rows = personalIdentity && !devices ? personalRows(options, value) : []
  const selectedCount = devices
    ? value.deviceIds.length
    : countSelectedCredentials(value, options) + rows.filter((row) => row.checked).length
  const totalCount = devices ? listedDevices.length : countTotalCredentials(options) + rows.length
  const sections = useCredentialSections(options)
  // Under "All" a new option is already in.
  const hasNew =
    !all &&
    unseen !== undefined &&
    (devices
      ? listedDevices.some((device) => unseen.deviceIds.includes(device.deviceId))
      : countSelectedCredentials(unseen) > 0)
  const title = devices ? t('Computers') : t('Credentials')
  const shownCount = all ? t('All') : selectedCount
  const Icon = devices ? Laptop : Shield
  const iconSize = devices ? 'h-4 w-4' : 'h-3.5 w-3.5'
  const hint = hasNew
    ? t('{title} ({selected}/{total} selected) · new options available', {
        title,
        selected: selectedCount,
        total: totalCount,
      })
    : t('{title} ({selected}/{total} selected)', {
        title,
        selected: selectedCount,
        total: totalCount,
      })
  const changeAll = (select: boolean) => {
    const next = select ? allCredentialAccess(options) : emptyCredentialAccess()

    onChange(
      devices
        ? { ...value, deviceIds: select ? selectAllDevices(value.deviceIds, options.devices) : [] }
        : {
            ...next,
            deviceIds: value.deviceIds,
            // Custom remote MCP servers stay opt-in: Select all never enables unselected
            // servers (keeping any already opted in), while Clear all clears them.
            mcpServerIds: select ? value.mcpServerIds : [],
            // Where own rows show, they follow Select all / Clear all like every other row.
            ...(personalIdentity
              ? setAllPersonal(value, rows, select)
              : {
                  ...(!select && value.teamIdentity ? { teamIdentity: value.teamIdentity } : {}),
                  personalCredentialIds: value.personalCredentialIds,
                }),
          },
    )
  }

  return (
    <Menu
      open={menuOpen}
      onOpenChange={(open) => {
        setMenuOpen(open)
        if (open) onOpen()
      }}
    >
      {asRow ? (
        <SummaryMenuRow
          title={hint}
          icon={<Icon className="size-3.5" strokeWidth={1.8} />}
          label={title}
          note={
            <span className="flex items-center gap-0.5 tabular-nums">
              {shownCount}
              <ChevronRight className="size-3.5" strokeWidth={1.8} />
            </span>
          }
        />
      ) : (
        <MenuTrigger
          className={clsx(
            'relative flex flex-shrink-0 items-center justify-center gap-1.5 transition-colors text-secondary hover:text-main hover:bg-state-hover data-[popup-open]:bg-state-selected data-[popup-open]:text-main',
            hero ? 'h-8 min-w-8 rounded-full px-2' : 'h-7 min-w-7 rounded-md px-1.5',
          )}
          title={hint}
          aria-label={title}
        >
          <Icon className={iconSize} strokeWidth={devices ? 1.75 : 2} />
          {/* A plain count, not a badge: nothing here waits on the person.
              Nothing to pick yet: a "0" reads as a warning, not a count. */}
          {totalCount > 0 && (
            <span className="text-[11.5px] leading-none tabular-nums">{shownCount}</span>
          )}
          {hasNew && (
            <span
              aria-hidden
              className="absolute -left-0.5 -top-0.5 h-2 w-2 rounded-full bg-action-primary"
            />
          )}
        </MenuTrigger>
      )}
      <MenuContent
        side={asRow ? 'bottom' : 'top'}
        align={asRow ? 'end' : 'start'}
        className="w-[340px]"
        positionerClassName={positionerClassName}
      >
        <div className="px-2 pt-1 pb-2 flex items-center gap-2 border-b border-line-control/60 mb-1.5">
          <Icon className={clsx(iconSize, 'text-tertiary')} strokeWidth={devices ? 1.575 : 1.8} />
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] text-main">{title}</div>
            {/* Under All the switch below already says so. */}
            {!all && (
              <div className="text-[11.5px] text-tertiary">
                {t('{picked} of {total} selected', { picked: selectedCount, total: totalCount })}
              </div>
            )}
          </div>
          {saving && (
            <Loader2
              className="h-3.5 w-3.5 animate-spin text-tertiary"
              aria-label={t('Updating selection')}
            />
          )}
          <button
            type="button"
            onClick={() => setMenuOpen(false)}
            className="h-6 w-6 rounded-md text-tertiary hover:text-main hover:bg-state-hover flex items-center justify-center"
            title={t('Close')}
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        </div>
        {totalCount === 0 && (
          <div className="px-2 py-3 text-[12px] text-tertiary">
            {devices
              ? t('No computers available to this team yet.')
              : t('No credentials bound to this team yet.')}
          </div>
        )}
        {totalCount > 0 && (
          <label className="px-2 pb-1.5 flex items-center gap-2 text-[12px] text-main">
            <span className="min-w-0 flex-1">
              <span className="block">{devices ? t('All computers') : t('All credentials')}</span>
              <span className="block text-[11.5px] text-tertiary">
                {devices
                  ? t('Includes computers added later.')
                  : t('Includes credentials added later.')}
              </span>
            </span>
            <Switch checked={all} onChange={(on) => save(setAll(stored, options, flag, on))} />
          </label>
        )}
        {/* All has nothing to pick: the list shows once the switch is off. */}
        {totalCount > 0 && !all && (
          <div className="px-2 pb-1.5 mb-1 flex items-center gap-2 border-b border-line-control/60">
            <button
              type="button"
              onClick={() => changeAll(true)}
              disabled={selectedCount === totalCount}
              className="text-[11.5px] text-link hover:underline disabled:text-tertiary disabled:no-underline disabled:cursor-default"
            >
              {t('Select all')}
            </button>
            <span className="text-tertiary text-[11px]">·</span>
            <button
              type="button"
              onClick={() => changeAll(false)}
              disabled={selectedCount === 0}
              className="text-[11.5px] text-secondary hover:text-main hover:underline disabled:text-tertiary disabled:no-underline disabled:cursor-default"
            >
              {t('Clear all')}
            </button>
          </div>
        )}
        {devices && !all && (
          <DeviceOptions options={options} value={value} unseen={unseen} onChange={onChange} />
        )}
        {!devices && !all && (
          <CredentialSelectorSectionList
            sections={sections}
            value={value}
            unseen={unseen}
            personal={personalIdentity && menuOpen ? personal : null}
            ownCredentials={options.personalCredentials ?? []}
            onChange={onChange}
          />
        )}
      </MenuContent>
    </Menu>
  )
}

function DeviceOptions({
  options,
  value,
  unseen,
  onChange,
}: Pick<CredentialSelectorControl, 'options' | 'value' | 'unseen' | 'onChange'>) {
  return (
    <>
      {buildDeviceCredentialSections(options.devices, value.deviceIds)
        .flatMap((section) => section.items)
        .map((device) => (
          <MenuCheckboxItem
            key={device.id}
            checked={value.deviceIds.includes(device.id)}
            onCheckedChange={(checked) =>
              onChange({
                ...value,
                deviceIds: checked
                  ? [...value.deviceIds, device.id]
                  : value.deviceIds.filter((id) => id !== device.id),
              })
            }
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] text-main">{device.label}</span>
              <span className="block text-[11.5px] text-tertiary">{device.sublabel}</span>
            </span>
            {unseen?.deviceIds.includes(device.id) && (
              <span className="text-[10px] text-primary">{t('New')}</span>
            )}
          </MenuCheckboxItem>
        ))}
    </>
  )
}
