import { CallButton } from '../../live-voice/CallButton'

import { SendControls } from './composerControls'
import { ComposerVoice } from './ComposerVoice'

import type { ComposerVoiceScope } from './ComposerVoice'
import type { CallTarget } from '../../live-voice/CallButton'

/**
 * The send controls, with the voice-input button before them while the composer can be edited.
 * With a `call` target, an empty composer offers a voice call in Send's place while the agent is
 * not running.
 */
export function ComposerSendControls({
  voice,
  ...props
}: Parameters<typeof SendControls>[0] & { voice?: ComposerVoiceScope & { call?: CallTarget } }) {
  const send = <SendControls {...props} />

  if (!voice || props.readOnly) return send
  const { call, ...scope } = voice

  return (
    <div className="flex items-center gap-1">
      <ComposerVoice {...scope} hero={props.hero} onSend={props.onSubmit} />
      {call && !props.runtimeCanCancel && !props.onConnectAgent ? (
        <CallButton
          target={call}
          editor={voice.editor}
          empty={!props.hasQueueablePayload}
          hero={props.hero}
          send={send}
        />
      ) : (
        send
      )}
    </div>
  )
}
