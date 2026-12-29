import { t } from '../../../i18n'

/** The count under the picker's title. Some languages count computers and credentials differently. */
export function selectedCountText(devices: boolean, picked: number, total: number): string {
  if (devices) return t('{picked} of {total} selected', { picked, total })

  return t('{picked} of {total} selected|credentials', { picked, total })
}
