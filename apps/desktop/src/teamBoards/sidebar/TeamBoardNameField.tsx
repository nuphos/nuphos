import clsx from 'clsx'
import { useState } from 'react'

import { InputGroupInput } from '../../components/ui/input-group'

/** How a rename ended: saved by Enter, cancelled by Esc, or saved by leaving the field. */
export type TeamBoardNameEnd = 'enter' | 'escape' | 'blur'

/** Clicks and presses in the field are typing, not folding or renaming the row. */
const keep = (event: { stopPropagation: () => void }) => event.stopPropagation()

/**
 * An inline name field for a sidebar row — a board's title or a folder's name.
 * Enter saves, Esc cancels (null), leaving it saves. A folder's name is edited
 * where it stands: same font, same place, nothing around it moving. A board's
 * title gets a boxed field.
 */
export function TeamBoardNameField({
  name,
  label,
  mark,
  inline,
  onDone,
}: {
  name: string
  label: string
  /** A data attribute the tests and styles can find this field by. */
  mark?: Record<string, boolean>
  /** Edited in place, with no box around it; for a folder's name. */
  inline?: boolean
  onDone: (name: string | null, how: TeamBoardNameEnd) => void
}) {
  const [value, setValue] = useState(name)
  // Enter and Esc finish before the blur that follows them; only the first counts.
  const [done, setDone] = useState(false)
  const finish = (next: string | null, how: TeamBoardNameEnd) => {
    if (done) return
    setDone(true)
    onDone(next, how)
  }
  const shared = {
    // The person just asked to name this.
    autoFocus: true,
    'aria-label': label,
    ...mark,
    value,
    onChange: (event: { target: { value: string } }) => setValue(event.target.value),
    onFocus: (event: { currentTarget: HTMLInputElement }) => event.currentTarget.select(),
    onBlur: () => finish(value, 'blur'),
  }

  if (inline)
    return (
      <input
        {...shared}
        maxLength={80}
        spellCheck={false}
        onPointerDown={keep}
        onClick={keep}
        onDoubleClick={keep}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            finish(value, 'enter')
          } else if (event.key === 'Escape') {
            event.preventDefault()
            finish(null, 'escape')
          }
        }}
        className={clsx(
          // Sized to its text like the name it replaces; the outline takes no room.
          'm-0 min-w-[3ch] max-w-full flex-1 border-0 bg-transparent p-0 [field-sizing:content]',
          '[font:inherit] [letter-spacing:inherit] text-main',
          'rounded-[3px] outline outline-1 outline-offset-2 outline-line-focus',
        )}
      />
    )

  return (
    <InputGroupInput
      {...shared}
      maxLength={200}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) finish(value, 'enter')
        else if (event.key === 'Escape') {
          event.stopPropagation()
          finish(null, 'escape')
        }
      }}
      className="text-[13px] text-main"
    />
  )
}
