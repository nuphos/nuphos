import { Switch } from '../../components/ui/Switch'
import { t } from '../../i18n'

import type { InstructionScope } from '../../types/instructions'

const NAMES: Record<InstructionScope, { turnOn: string; turnOff: string }> = {
  team: { turnOn: t('Turn on team Instructions'), turnOff: t('Turn off team Instructions') },
  personal: {
    turnOn: t('Turn on personal Instructions'),
    turnOff: t('Turn off personal Instructions'),
  },
}

// Turns a whole scope of instructions off for every Bot and task; what is saved stays.
export function InstructionScopeSwitch({
  scope,
  off,
  disabled,
  onChange,
}: {
  scope: InstructionScope
  off: boolean
  disabled: boolean
  onChange: (enabled: boolean) => void
}) {
  return (
    <Switch
      checked={!off}
      disabled={disabled}
      onChange={onChange}
      label={off ? NAMES[scope].turnOn : NAMES[scope].turnOff}
    />
  )
}
