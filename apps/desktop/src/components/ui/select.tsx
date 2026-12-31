import { Select as SelectPrimitive } from '@base-ui/react/select'
import clsx from 'clsx'
import { Check, ChevronDown } from 'lucide-react'

import { t } from '../../i18n'

import { capCenterClass, fieldClass } from './input-group'

import type { ReactNode } from 'react'

export type AppSelectOption = {
  value: string
  /** Text only: it is trimmed to its letters to center them, so a picture goes in `icon`. */
  label: string
  icon?: ReactNode
  description?: ReactNode
  disabled?: boolean
}

type AppSelectProps = {
  value: string
  onValueChange: (value: string) => void
  options: AppSelectOption[]
  placeholder?: ReactNode
  disabled?: boolean
  autoFocus?: boolean
  id?: string
  ariaLabel?: string
  className?: string
  triggerClassName?: string
  positionerClassName?: string
  contentClassName?: string
  itemClassName?: string
  onOpenChange?: (open: boolean) => void
  /** `md` (36px) in forms, like a text input; `sm` (32px) beside small Buttons. */
  size?: 'md' | 'sm'
  /** `false` drops the full-window backdrop, for a window that passes clicks outside its content through. */
  modal?: boolean
}

function popupOrigin(
  side: 'top' | 'bottom' | 'left' | 'right' | 'inline-end' | 'inline-start' | 'none',
) {
  if (side === 'top') return 'bottom left'
  if (side === 'left') return 'right top'
  if (side === 'right' || side === 'inline-end') return 'left top'

  return 'top left'
}

export function AppSelect({
  value,
  onValueChange,
  options,
  placeholder = t('Select'),
  disabled,
  autoFocus,
  id,
  ariaLabel,
  className,
  triggerClassName,
  positionerClassName,
  contentClassName,
  itemClassName,
  onOpenChange,
  size = 'md',
  modal,
}: AppSelectProps) {
  const selected = options.find((option) => option.value === value)

  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={(nextValue) => onValueChange(nextValue ?? '')}
      disabled={disabled}
      onOpenChange={onOpenChange}
      modal={modal}
    >
      <div className={clsx('relative', className)}>
        <SelectPrimitive.Trigger
          id={id}
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          className={clsx(
            // A text input shows focus with its border only; drop the inset ring buttons get.
            // A pointer click keeps the resting border: only keyboard focus is highlighted.
            'inline-flex min-w-0 items-center justify-between gap-2 text-left transition-colors focus-visible:shadow-none disabled:cursor-not-allowed disabled:opacity-50 [&:focus:not(:focus-visible)]:border-main',
            fieldClass,
            size === 'sm' ? 'h-8' : 'h-9',
            triggerClassName,
          )}
        >
          <SelectPrimitive.Value
            placeholder={placeholder}
            className="flex min-w-0 flex-1 items-center gap-2"
          >
            {() => (
              <>
                {selected?.icon && (
                  <span aria-hidden className="flex flex-shrink-0">
                    {selected.icon}
                  </span>
                )}
                {/* The box is trimmed to the baseline, so clip only sideways: descenders stay whole. */}
                <span
                  className={clsx(
                    'block min-w-0 flex-1 overflow-x-clip text-ellipsis whitespace-nowrap',
                    capCenterClass,
                    !selected && 'text-tertiary',
                  )}
                >
                  {selected?.label ?? placeholder}
                </span>
              </>
            )}
          </SelectPrimitive.Value>
          <SelectPrimitive.Icon className="flex h-4 w-4 flex-shrink-0 items-center justify-center text-tertiary">
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>

        <SelectPrimitive.Portal>
          <SelectPrimitive.Positioner
            sideOffset={6}
            align="start"
            alignItemWithTrigger={false}
            className={clsx('z-floating', positionerClassName)}
          >
            <SelectPrimitive.Popup
              className={(state) =>
                clsx(
                  't-dropdown outline-none max-h-72 min-w-[var(--anchor-width)] overflow-auto scrollbar-thin rounded-lg border border-line-control/60 bg-main p-0 shadow-[0_4px_6px_-5px_rgba(0,0,0,0.2)]',
                  state.open && 'is-open',
                  state.transitionStatus === 'ending' && 'is-closing',
                  contentClassName,
                )
              }
              style={(state) => ({ transformOrigin: popupOrigin(state.side) })}
            >
              <SelectPrimitive.List>
                {options.map((option) => (
                  <SelectPrimitive.Item
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                    className={(state) =>
                      clsx(
                        'flex min-h-7 cursor-default select-none items-center gap-2 px-2 py-1.5 text-[13px] text-main outline-none transition-colors',
                        state.highlighted && 'bg-state-selected',
                        state.disabled && 'pointer-events-none opacity-50',
                        itemClassName,
                      )
                    }
                  >
                    <span className="flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center text-main">
                      <SelectPrimitive.ItemIndicator>
                        <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
                      </SelectPrimitive.ItemIndicator>
                    </span>
                    {option.icon && (
                      <span aria-hidden className="flex flex-shrink-0">
                        {option.icon}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <SelectPrimitive.ItemText>
                        <span className="block truncate">{option.label}</span>
                      </SelectPrimitive.ItemText>
                      {option.description && (
                        <span className="block truncate text-[12px] text-tertiary">
                          {option.description}
                        </span>
                      )}
                    </span>
                  </SelectPrimitive.Item>
                ))}
              </SelectPrimitive.List>
            </SelectPrimitive.Popup>
          </SelectPrimitive.Positioner>
        </SelectPrimitive.Portal>
      </div>
    </SelectPrimitive.Root>
  )
}
