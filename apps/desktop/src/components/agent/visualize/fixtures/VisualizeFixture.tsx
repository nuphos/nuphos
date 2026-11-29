// Inline visualizations as the app wires them: posts in a channel or a Bot
// chat (the real ChannelMessage, an agent's and a person's) and a reply in a
// conversation, under a prompt context fed to the composer's real seed hook,
// with a plain textarea standing in for the editor. Driven by
// scripts/visualize-ui.mjs.
import '../../../../index.css'
import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { ThemeProvider } from '../../../../hooks/ThemeProvider'
import { useTheme } from '../../../../hooks/useTheme'
import { ChannelMessage } from '../../../channels/ChannelPost'
import { MessageResponse } from '../../MessageResponse'
import { useComposerSeed } from '../../panel/useComposerSeed'
import { VISUALIZE_DEMO_MARKDOWN } from '../visualizeDemoContent'
import { VisualizePromptContext, useLocalPromptSeed } from '../visualizePromptContext'

import type { AgentPersistedMessage } from '../../../../api'
import type { ComposerState } from '../../panel/useComposerState'

const HUMAN_FENCE = '```nuphos-visualize\n<b id="human">from a person</b>\n```'
const REPLY = '```nuphos-visualize title="Reply"\n<div id="reply">in a reply</div>\n```'

const post = (id: string, text: string, sender: Record<string, string>, source: object) =>
  ({
    id,
    role: 'user',
    parts: [{ type: 'text', text }],
    createdAt: '2026-11-29T09:00:00Z',
    metadata: { version: 1, sender, sentAt: '2026-11-29T09:00:00Z', ...source },
  }) as unknown as AgentPersistedMessage

const agentPost = post(
  'a1',
  VISUALIZE_DEMO_MARKDOWN,
  {
    type: 'agent',
    id: 'bot-1',
    displayName: 'Nuphos Engineer',
    agentRuntime: 'claude-code',
  },
  // What a Bot's channel_post carries.
  { source: 'agent.thread', sourceSessionId: 'bot-1' },
)
const humanPost = post(
  'h1',
  HUMAN_FENCE,
  { type: 'user', id: 'u-2', displayName: 'Mei' },
  { source: 'nuphos' },
)
const links = { channelId: 'c-1', renderLink: (_: string, children: unknown) => children }

function ThemeButtons() {
  const { setPreference } = useTheme()

  return (
    <div className="flex gap-2 text-[13px]">
      <button type="button" onClick={() => setPreference('light')}>
        Light
      </button>
      <button type="button" onClick={() => setPreference('dark')}>
        Dark
      </button>
    </div>
  )
}

export function Harness() {
  const [draft, setDraft] = useState('')
  const [sent, setSent] = useState<string[]>([])
  const lastNonce = useRef<number | null>(null)
  const prompt = useLocalPromptSeed(null, undefined, true)
  const state = {
    seedAlreadySeen: (nonce: number) => {
      if (lastNonce.current === nonce) return true
      lastNonce.current = nonce

      return false
    },
    setFilePaths: () => {},
    clearEditor: () => setDraft(''),
  } as unknown as ComposerState

  useComposerSeed(state, {
    readOnly: false,
    sendBlocked: false,
    streaming: false,
    pendingSeed: prompt.seed,
    onSend: (text) => {
      setSent((list) => [...list, text])

      return true
    },
    onSeedConsumed: prompt.consumed,
    clearDraft: () => setDraft(''),
    insertText: (text) => setDraft((d) => d + text),
    insertMention: (text) => setDraft((d) => d + text),
  })
  const shared = { at: 0, fresh: false, ownAgent: false, viewerId: 'viewer', teamId: 't-1' }

  return (
    <VisualizePromptContext.Provider value={prompt.actions}>
      <div
        className="flex flex-col gap-3 bg-surface-sheet p-3 text-main"
        style={{ minHeight: '100vh' }}
      >
        <ThemeButtons />
        <div data-testid="channel" className="flex w-[900px] flex-col gap-3">
          <div data-testid="agent-post">
            <ChannelMessage
              {...shared}
              message={agentPost}
              first
              links={links as never}
              onOpenSession={() => {}}
            />
          </div>
          <div data-testid="human-post">
            <ChannelMessage
              {...shared}
              message={humanPost}
              first
              links={links as never}
              onOpenSession={() => {}}
            />
          </div>
        </div>
        <div data-testid="reply" className="w-[900px]">
          <MessageResponse visualize>{REPLY}</MessageResponse>
        </div>
        <ul data-testid="sent" className="text-[13px]">
          {sent.map((text, i) => (
            <li key={i}>sent: {text}</li>
          ))}
        </ul>
        <textarea
          data-testid="composer"
          readOnly
          value={draft}
          className="h-16 w-[420px] flex-shrink-0 rounded border border-line-control bg-transparent p-2 text-[13px] outline-none focus:border-line-focus"
        />
      </div>
    </VisualizePromptContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <Harness />
  </ThemeProvider>,
)
