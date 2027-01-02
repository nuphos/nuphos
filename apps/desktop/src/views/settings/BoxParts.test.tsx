import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { RuntimeInstance } from '../../types/runtime'
import type { ReactNode } from 'react'

mock.module('../../components/ui/menu', () => ({
  Menu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuTrigger: ({ children }: { children: ReactNode }) => createElement('button', null, children),
  MenuContent: ({ children }: { children: ReactNode }) => createElement('ul', null, children),
  MenuItem: ({ children, disabled }: { children: ReactNode; disabled?: boolean }) =>
    createElement('li', { 'aria-disabled': disabled ? 'true' : undefined }, children),
}))

const { RuntimesMenu } = await import('./BoxParts')

test('the runtimes menu lists each one by the name a person gave it, else its account', () => {
  const runtime = (id: string, local: Partial<RuntimeInstance['local']>) =>
    ({
      id,
      provider: 'claude-code',
      kind: 'local',
      local: { signedIn: true, ...local },
    }) as RuntimeInstance
  const account = { accountLabel: 'Claude Code · sam@example.com' }
  const html = renderToStaticMarkup(
    createElement(RuntimesMenu, {
      agents: [
        runtime('named', { ...account, agentLabel: 'team-1' }),
        runtime('numbered', { ...account, agentLabel: 'Claude Code 2' }),
        runtime('default', {}),
      ],
      computer: 'Studio',
      running: true,
      onSelect: () => {},
    }),
  )

  assert.deepEqual(
    html
      .split('</li>')
      .slice(0, -1)
      .map((row) => row.slice(row.lastIndexOf('>') + 1)),
    ['team-1', 'Claude Code · sam@example.com', 'Claude Code'],
  )
})
