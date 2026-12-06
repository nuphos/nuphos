import { useId } from 'react'

import { t } from '../../i18n'
import { Checkbox } from '../ui/checkbox'

/** Whether teammates may find a Bot and add it to their chats, where it works with its owner's access. */
export function PublicBotField({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}) {
  const descriptionId = useId()

  return (
    <div className="space-y-1.5">
      <label className="flex w-fit cursor-pointer items-center gap-2 text-[13px] text-secondary">
        <Checkbox
          checked={checked}
          onCheckedChange={onChange}
          disabled={disabled}
          aria-describedby={descriptionId}
        />
        {t('Public')}
      </label>
      <p id={descriptionId} className="pl-6 text-[12px] leading-relaxed text-tertiary">
        {t(
          'Teammates can find this Bot and add it to their chats, where it works with your access.',
        )}{' '}
        {t(
          'Turning this off removes the Bot from teammates’ group chats and it stops replying in their direct chats.',
        )}
      </p>
    </div>
  )
}
