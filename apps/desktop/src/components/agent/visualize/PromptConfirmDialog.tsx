import { Send } from 'lucide-react'
import { useState } from 'react'

import { t } from '../../../i18n'
import { AppAlertDialog } from '../../ui/alert-dialog'

import { VISUALIZE_PROMPT_MAX } from './visualizeSandbox'

/** The prompt a page or a follow-up chip asked to send, for the user to read, edit and send. */
export function PromptConfirmDialog({
  prompt,
  onSend,
  onClose,
}: {
  prompt: string | null
  onSend: (text: string) => void
  onClose: () => void
}) {
  const [text, setText] = useState(prompt ?? '')
  const [shown, setShown] = useState(prompt)

  // A new request starts from its own text, not the last one's edits.
  if (prompt !== shown) {
    setShown(prompt)
    setText(prompt ?? '')
  }
  const trimmed = text.trim()

  return (
    <AppAlertDialog
      open={prompt !== null}
      title={t('Send this message?')}
      icon={<Send className="h-4 w-4" strokeWidth={2} />}
      confirmLabel={t('Send')}
      description={
        <div className="flex flex-col gap-2">
          <span>
            {t('The visualization wants to send this as your next message. You can edit it first.')}
          </span>
          <textarea
            aria-label={t('Message to send')}
            data-testid="visualize-confirm-text"
            className="selectable min-h-[96px] w-full resize-y rounded-md border border-line-control bg-surface-sunken px-2.5 py-2 text-[13px] text-main outline-none focus:border-line-focus"
            maxLength={VISUALIZE_PROMPT_MAX}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
      }
      onConfirm={() => {
        if (trimmed) onSend(trimmed)
      }}
      onClose={onClose}
    />
  )
}
