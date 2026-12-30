import { t } from '../../../i18n'
import { Button } from '../../ui/button'

import { RuntimeSelector } from './RuntimeSelector'

import type { RuntimeControl } from './RuntimeSelector'

/** A failed reply's Switch runtime: the banner's button opens the runtime list on the spot. */
export function BannerRuntimePicker({ control }: { control: RuntimeControl }) {
  return (
    <RuntimeSelector
      {...control}
      trigger={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="shrink-0"
          disabled={control.selectDisabled}
        >
          {t('Switch runtime')}
        </Button>
      }
    />
  )
}
