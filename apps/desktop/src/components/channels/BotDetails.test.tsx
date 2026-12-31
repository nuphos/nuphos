import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { queryKeys } from '../../lib/query/keys'

import type { BotGuestChat } from '../../api/bot-directory-types'

type PanelProps = {
  teammates?: unknown
}

let panel: PanelProps | undefined

mock.module('../agent/summary/ChatSummaryPanel', () => ({
  ChatSummaryPanel: (props: PanelProps) => {
    panel = props

    return null
  },
}))
mock.module('../sidebar/agentSessions', () => ({
  useAgentSessions: () => ({ data: [] }),
  setChatInstructions: async () => {},
}))
mock.module('../agent/panel/sessionBypass', () => ({ useBypassControl: () => {} }))
const { BotDetailsPanel } = await import('./BotDetails')

const guestChat: BotGuestChat = {
  sessionId: 'c1',
  group: false,
  title: '',
  user: { id: 'u1', name: 'Alice', email: 'a@x.dev', avatarURL: '' },
  lastActiveAt: '2026-01-01T00:00:00Z',
  archived: false,
  botToBot: false,
  bots: [],
  own: false,
}

function renderPanel({
  owned = true,
  chats,
}: {
  owned?: boolean
  chats?: BotGuestChat[]
} = {}) {
  panel = undefined
  const client = new QueryClient()

  // The list is read from the cache, so the static render sees it without a fetch.
  if (chats) client.setQueryData(queryKeys.botGuestChats('team-a', 'bot-1'), chats)
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <BotDetailsPanel
        teamId="team-a"
        bot="bot-1"
        title="Scribe"
        agents={[]}
        loading={false}
        owned={owned}
        botState={undefined}
        onEdited={() => {}}
        onOpenSession={() => {}}
        credentials={undefined}
        runtime={undefined}
      />
    </QueryClientProvider>,
  )
}

test("Teammates' chats is a slot of the panel, for the owner when there are chats", () => {
  renderPanel({ chats: [guestChat] })
  assert.ok(panel?.teammates, 'the owner sees the section below Sub-tasks')
})

test("Teammates' chats stays out for a non-owner and for no chats", () => {
  renderPanel({ owned: false, chats: [guestChat] })
  assert.ok(!panel?.teammates)
  renderPanel({ chats: [] })
  assert.ok(!panel?.teammates)
})
