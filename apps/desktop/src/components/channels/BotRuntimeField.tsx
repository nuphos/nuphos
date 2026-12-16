import { t } from '../../i18n'
import { RuntimeSelector } from '../agent/panel/RuntimeSelector'

import type { RuntimeControl } from '../agent/panel/RuntimeSelector'

/** The Runtime field of a dialog that creates a Bot, laid out like Edit Bot's. */
export function BotRuntimeField({
  control,
  disabled,
}: {
  control: RuntimeControl
  disabled?: boolean
}) {
  return (
    <div role="group" aria-label={t('Runtime')}>
      <span className="mb-1.5 block text-[12.5px] font-medium text-secondary">{t('Runtime')}</span>
      <RuntimeSelector {...control} selectDisabled={disabled} asField />
    </div>
  )
}
