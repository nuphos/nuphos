import { CornerDownRight } from 'lucide-react'
import { useContext, useState } from 'react'

import { PromptConfirmDialog } from './PromptConfirmDialog'
import { VisualizePromptContext } from './visualizePromptContext'

import type { ReactNode } from 'react'

/**
 * A `:codex-followup[Label]{prompt="…"}` chip. Its label is not its prompt, so
 * a click shows the prompt to confirm or edit before it is sent. Where nothing
 * can be sent (a read-only chat, a channel), it stays the label as text.
 */
export function FollowupButton({ prompt, children }: { prompt: string; children: ReactNode }) {
  const prompts = useContext(VisualizePromptContext)
  const [confirming, setConfirming] = useState<string | null>(null)

  if (!prompts) return <>{children}</>

  return (
    <>
      <button
        type="button"
        data-testid="codex-followup"
        title={prompt}
        className="mx-0.5 inline-flex cursor-pointer items-center gap-1 rounded-full border border-line-control bg-state-selected px-2.5 py-0.5 align-baseline text-[13px] text-main transition-colors hover:bg-state-hover"
        onClick={() => setConfirming(prompt)}
      >
        <CornerDownRight className="h-3 w-3 text-tertiary" strokeWidth={2.2} />
        {children}
      </button>
      <PromptConfirmDialog
        prompt={confirming}
        onSend={prompts.send}
        onClose={() => setConfirming(null)}
      />
    </>
  )
}
