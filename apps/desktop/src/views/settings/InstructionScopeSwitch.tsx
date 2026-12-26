import { Switch } from '../../components/ui/Switch'
import { t } from '../../i18n'

// Turns a whole scope of instructions off for every Bot and task; what is saved stays.
export function InstructionScopeSwitch({
  off,
  disabled,
  onChange,
}: {
  off: boolean
  disabled: boolean
  onChange: (enabled: boolean) => void
}) {
  return (
    <Switch
      checked={!off}
      disabled={disabled}
      onChange={onChange}
      label={off ? t('Turn on') : t('Turn off')}
    />
  )
}
