import { Loader2 } from 'lucide-react'
import { useContext, useState } from 'react'

import { t } from '../../../i18n'

import { PromptConfirmDialog } from './PromptConfirmDialog'
import { VisualizeFrame } from './VisualizeFrame'
import { VisualizePromptContext } from './visualizePromptContext'
import { VISUALIZE_HTML_MAX, visualizeTitle } from './visualizeSandbox'

/**
 * A ```nuphos-visualize fence: the HTML in it, live, as part of the message.
 * No frame, header or buttons around it: the page sits in the text flow at
 * the message's width, on a transparent ground. Its `title="…"` only names
 * the frame for assistive technology.
 */
export function VisualizeBlock({
  code,
  isIncomplete,
  meta,
}: {
  code: string
  isIncomplete: boolean
  language: string
  meta?: string
}) {
  const prompts = useContext(VisualizePromptContext)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const title = visualizeTitle(meta) ?? t('Visualization')

  let body

  if (isIncomplete)
    body = (
      <div className="flex items-center gap-2 py-1 text-[12.5px] text-tertiary">
        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
        {t('Drawing the visualization…')}
      </div>
    )
  else if (code.length > VISUALIZE_HTML_MAX)
    body = (
      <p className="text-[12.5px] text-tertiary">
        {t('This visualization is too large to show here.')}
      </p>
    )
  else
    body = (
      <>
        <VisualizeFrame
          html={code}
          title={title}
          onSend={prompts ? setConfirming : undefined}
          onInsert={prompts?.insert}
          onError={setError}
        />
        {error && <p className="mt-1 truncate text-[12px] text-error">{error}</p>}
      </>
    )

  return (
    <div className="my-2" data-testid="visualize-block">
      {body}
      {prompts && (
        <PromptConfirmDialog
          prompt={confirming}
          onSend={prompts.send}
          onClose={() => setConfirming(null)}
        />
      )}
    </div>
  )
}
