import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { queryKeys } from '../../lib/query/keys'

import type { BotGuestChat } from '../../api/bot-directory-types'
import type { SessionInputRequest } from '../agent/summary/sessionInputRequests'
import type { ReactElement } from 'react'

type PanelProps = {
  onSelectRequest?: (request: SessionInputRequest) => void
  lead?: ReactElement<{ children: ReactElement[] }>
  afterRequests?: ReactElement
  teammates?: unknown
}

let panel: PanelProps | undefined
let listed: { sessionId: string }[] = []

mock.module('../agent/summary/ChatSummaryPanel', () => ({
  ChatSummaryPanel: (props: PanelProps) => {
    panel = props

    return null
  },
}))
mock.module('../agent/summary/useSessionInputRequests', () => ({
  useSessionInputRequests: () => ({ requests: [], loaded: true, failed: false }),
}))
mock.module('../sidebar/agentSessions', () => ({
  useAgentSessions: () => ({ data: listed }),
  setChatInstructions: async () => {},
}))
mock.module('../agent/panel/sessionBypass', () => ({ useBypassControl: () => {} }))
const picked: [string, string][] = []

mock.module('../../views/inbox/inboxSelection', () => ({
  selectInboxQuestion: (teamId: string, id: string) => picked.push([teamId, id]),
}))

const modes: [string, number][] = []

mock.module('../sidebar/sidebarModeStore', () => ({
  setSidebarMode: (teamId: string, page: number) => modes.push([teamId, page]),
}))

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
  onOpenSession = () => {},
  onOpenLink,
}: {
  owned?: boolean
  chats?: BotGuestChat[]
  onOpenSession?: (sessionId: string) => void
  onOpenLink?: (href: string) => void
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
        onOpenSession={onOpenSession}
        onOpenLink={onOpenLink}
        credentials={undefined}
        runtime={undefined}
      />
    </QueryClientProvider>,
  )
}

// #4069: "Needs your input" in a Bot's details answered a question inside the
// panel; it opens the Inbox page on that question instead.
test("a question under the Bot details' Needs your input opens the Inbox on it", () => {
  const opened: string[] = []

  renderPanel({
    onOpenSession: () => assert.fail('the question must not open a session'),
    onOpenLink: (href) => opened.push(href),
  })
  assert.ok(panel?.onSelectRequest, 'the Bot details pick where a question opens')
  panel.onSelectRequest({
    sessionId: 'task-1',
    inputRequest: { id: 'q1', question: 'Which region?' },
  } as SessionInputRequest)

  assert.deepEqual(picked, [['team-a', 'q1']])
  // The sidebar turns to the Inbox list (page 2), as the Inbox tab would.
  assert.deepEqual(modes, [['team-a', 2]])
  assert.deepEqual(opened, ['/teams/team-a/inbox'])
})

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

// A group chat switches Bots in one panel; what was typed for one must not reach the next.
test("each Bot's settings are keyed by the Bot", () => {
  listed = [{ sessionId: 'bot-1' }]
  renderPanel()
  listed = []

  assert.equal(panel?.lead?.props.children[0]?.key, 'bot-1')
  assert.equal(panel?.afterRequests?.key, 'bot-1')
})
