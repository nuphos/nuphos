import { useState } from 'react'

import { t } from '../../../i18n'
import { isImeEnter } from '../../../lib/imeEnter'
import { isImeEscape } from '../../../lib/imeEscape'
import { Button } from '../../ui/button'
import { InputGroup, InputGroupInput } from '../../ui/input-group'

/** Inline editor for a sent message. Sending runs it in a new task, so this one stays as it was. */
export function EditMessageForm({
  text,
  onCancel,
  onSend,
}: {
  text: string
  onCancel: () => void
  onSend: (text: string) => void
}) {
  const [draft, setDraft] = useState(text)
  const trimmed = draft.trim()

  return (
    <InputGroup
      render={<form />}
      className="flex w-full flex-col gap-2 rounded-2xl border border-main bg-state-selected p-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (trimmed) onSend(trimmed)
      }}
    >
      <InputGroupInput
        render={<textarea />}
        autoFocus
        value={draft}
        aria-label={t('Edit message')}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            // Esc also stops a running turn; here it only cancels the edit.
            event.stopPropagation()
            if (!isImeEscape(event.nativeEvent)) onCancel()
          }
          if (isImeEnter(event.nativeEvent)) return
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            if (trimmed) onSend(trimmed)
          }
        }}
        className="max-h-[40vh] min-h-[44px] w-full resize-none px-1.5 py-1 text-[13.5px] text-main [field-sizing:content]"
      />
      <div className="flex items-center justify-end gap-1.5">
        <span className="mr-auto pl-1.5 text-[11.5px] text-tertiary">
          {t('Runs in a new task. This one stays as it is.')}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t('Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!trimmed}>
          {t('Send in new task')}
        </Button>
      </div>
    </InputGroup>
  )
}
