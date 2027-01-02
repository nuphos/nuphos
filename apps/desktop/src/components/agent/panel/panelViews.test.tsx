import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { PanelViewCtx } from './ctx'

mock.module('../../../hooks/useCurrentUser', () => ({ useCurrentUser: () => null }))
mock.module('./conversationRuntimeControl', () => ({
  useConversationRuntimeControl: () => ({ runtimeControl: undefined }),
}))
mock.module('./useSignInHold', () => ({ useSignInHold: () => {} }))
mock.module('./useViewOnlyNotice', () => ({ useViewOnlyNotice: () => {} }))
mock.module('./useTurnFailureActions', () => ({ useTurnFailureActions: () => ({}) }))
mock.module('./turnRetryContext', async () => ({
  TurnRetryContext: (await import('react')).createContext(null),
  useFailedTurnRetry: () => {},
}))
mock.module('./Conversation', () => ({ RetainedConversations: () => null }))
mock.module('./Composer', () => ({ Composer: () => null }))
const { PanelConversationPage } = await import('./panelViews')
const render = (showingConversationPage: boolean) =>
  renderToStaticMarkup(
    createElement(PanelConversationPage, {
      c: { activeTab: null, tabs: [], showingConversationPage } as unknown as PanelViewCtx,
    }),
  )

test('the opening spinner turns only on the page that is shown', () => {
  assert.match(render(true), /animate-spin/)
  // This page stays mounted behind the Tasks home, where a spinner goes on drawing unseen.
  assert.doesNotMatch(render(false), /animate-spin/)
})
