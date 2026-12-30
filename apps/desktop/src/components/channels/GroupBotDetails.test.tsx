import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

import type { BotDetailsPanel } from './BotDetails'
import type { ComponentProps } from 'react'

let shown: ComponentProps<typeof BotDetailsPanel> | undefined

mock.module('./BotDetails', () => ({
  BotDetailsPanel: (props: ComponentProps<typeof BotDetailsPanel>) => {
    shown = props

    return null
  },
}))
mock.module('./useBotCredentials', () => ({ useBotCredentials: () => null }))
mock.module('./useBotRuntimeControl', () => ({ useBotRuntimeControl: () => null }))

const window = new Window({ url: 'http://localhost/' })

Object.assign(globalThis, {
  window,
  document: window.document,
  location: window.location,
  navigator: window.navigator,
  localStorage: window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})

const { createRoot } = await import('react-dom/client')
const { queryClient } = await import('../../lib/query/client')
const { queryKeys } = await import('../../lib/query/keys')
const { GroupBotDetails } = await import('./GroupBotDetails')

test('#8975: your own Bot stays yours, by name, after it leaves the group', async () => {
  queryClient.setQueryData(queryKeys.agentSessions('team'), [
    { sessionId: 'bot', title: 'Release helper', isOwner: true },
  ])

  const root = createRoot(document.createElement('div'))

  await act(async () =>
    root.render(
      <GroupBotDetails
        teamId="team"
        named={{ bot: 'bot' }}
        user={{ id: 'me' } as ComponentProps<typeof GroupBotDetails>['user']}
        agents={[]}
        refresh={mock()}
        onOpenSession={mock()}
      />,
    ),
  )
  await act(async () => root.unmount())

  assert.equal(shown?.owned, true)
  assert.equal(shown?.readable, true)
  assert.equal(shown?.title, 'Release helper')
})
