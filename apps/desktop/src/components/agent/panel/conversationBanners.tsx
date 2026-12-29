import { useId, useState } from 'react'

import { t } from '../../../i18n'
import { Modal } from '../../Modal'
import { Button } from '../../ui/button'

// Optional detail prompt after a thumbs-down. The vote itself was recorded on
// click — skipping here loses nothing.
export function FeedbackCommentDialog({
  onClose,
  onSubmit,
}: {
  onClose: () => void
  onSubmit: (comment: string) => void
}) {
  const [comment, setComment] = useState('')
  const noteId = useId()
  const submit = () => {
    const trimmed = comment.trim()

    if (!trimmed) return onClose()
    onSubmit(trimmed)
  }

  return (
    <Modal open onClose={onClose} title={t('Help us improve')} width={440}>
      <div className="px-5 py-4 space-y-2 text-[13px]">
        <div className="text-secondary">
          {t('Thanks for the feedback — mind sharing what went wrong with this response?')}
        </div>
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          autoFocus
          rows={4}
          aria-describedby={noteId}
          placeholder={t('What was inaccurate, unhelpful, or unexpected? (optional)')}
          className="w-full px-2.5 py-1.5 rounded-md bg-surface border border-line-control text-main outline-none focus:border-line-focus resize-none"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <p id={noteId} className="text-[12px] leading-relaxed text-tertiary">
          {t(
            'The people who run your Nuphos service can read this comment. It isn’t end-to-end encrypted.',
          )}
        </p>
      </div>
      <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-line-control">
        <button
          onClick={onClose}
          className="px-3 py-1.5 rounded-md text-secondary hover:text-main text-[12.5px]"
        >
          {t('Skip')}
        </button>
        <Button size="sm" onClick={submit}>
          {t('Send feedback')}
        </Button>
      </div>
    </Modal>
  )
}
