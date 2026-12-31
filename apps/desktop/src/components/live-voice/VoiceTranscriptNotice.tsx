import { AudioLines } from 'lucide-react'

import { t } from '../../i18n'

/** Shown in place of call-period chat bubbles until the active live voice call ends. */
export function VoiceTranscriptNotice() {
  return (
    <div data-live-voice-transcript-held className="flex items-center gap-3 py-1">
      <span className="h-px flex-1 bg-surface-sunken" />
      <span className="flex items-center gap-1.5 rounded-full border border-line-control/60 bg-main px-3 py-1 text-[12px] text-secondary">
        <AudioLines className="h-3 w-3 shrink-0 text-secondary" strokeWidth={2} />
        {t('Voice call transcript will appear when the call ends')}
      </span>
      <span className="h-px flex-1 bg-surface-sunken" />
    </div>
  )
}
