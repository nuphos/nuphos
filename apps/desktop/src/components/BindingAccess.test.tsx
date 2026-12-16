import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

let allowList = ['owner']
let me = 'viewer'
let role = 'MEMBER'
const saved: unknown[] = []

mock.module('../api', () => ({
  api: {
    atlasListTeamMembers: async () => [
      { id: 'owner', name: 'Alex', email: 'alex@example.com' },
      { id: 'viewer', name: 'Sam', email: 'sam@example.com' },
    ],
    atlasGetAwsAccountAccess: async () => ({ ownerUserId: 'owner', memberAllowList: allowList }),
    atlasUpdateAwsAccountAccess: async (_team: string, _id: string, input: unknown) => {
      saved.push(input)

      return { ownerUserId: 'owner', ...(input as object) }
    },
  },
}))
mock.module('../hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ id: me }) }))
mock.module('../hooks/useTeamRole', () => ({ useTeamRole: () => role }))
mock.module('./ui/toast', () => ({ toast: { apiError: () => {} } }))

const { BindingAccessSection } = await import('./BindingAccess')

/** Renders the AWS role's access section and hands its container to `check`. */
async function withSection(check: (container: HTMLElement) => Promise<void> | void) {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        createElement(BindingAccessSection, {
          teamId: 'team',
          provider: 'aws',
          resourceId: 'account',
          secondaryId: 'role',
        }),
      )
    })
    await check(container as unknown as HTMLElement)
  } finally {
    await act(async () => root.unmount())
    await dom.happyDOM.close()
  }
}

function saveButton(container: HTMLElement) {
  return [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Save access',
  )
}

const RETIRED =
  'Sharing with specific people is no longer available. Choose Private or Everyone in the team.'

for (const [name, list, hint, absent] of [
  [
    'private',
    ['owner'],
    'Only its owner can change who may use it.',
    'Once it is shared, only team administrators can change who may use it.',
  ],
  [
    'shared with everyone',
    ['*'],
    'Once it is shared, only team administrators can change who may use it.',
    'Only its owner can change who may use it.',
  ],
  [
    'shared with specific members',
    ['owner', 'viewer'],
    'Once it is shared, only team administrators can change who may use it.',
    'Only its owner can change who may use it.',
  ],
] as const) {
  test(`a non-owner member sees the correct hint for a binding ${name}`, async () => {
    allowList = [...list]
    me = 'viewer'
    role = 'MEMBER'
    await withSection((container) => {
      assert.ok(
        container.textContent.includes(hint),
        `Expected ${hint}; received ${container.textContent}`,
      )
      assert.ok(!container.textContent.includes(absent))
      assert.ok(!container.textContent.includes(RETIRED))
      assert.equal(
        container.querySelector('[aria-disabled]')?.getAttribute('aria-disabled'),
        'true',
      )
      assert.equal(saveButton(container)?.disabled, true)
    })
  })
}

test('an admin must replace a list of chosen members with private or the team', async () => {
  allowList = ['owner', 'viewer']
  me = 'admin'
  role = 'ADMINISTRATOR'
  await withSection((container) => {
    assert.ok(container.textContent.includes(RETIRED), container.textContent)
    assert.equal(saveButton(container)?.disabled, true)
  })
})

test('the owner saving a private binding keeps it to themselves', async () => {
  allowList = ['owner']
  me = 'owner'
  role = 'MEMBER'
  saved.length = 0
  await withSection(async (container) => {
    assert.ok(!container.textContent.includes(RETIRED))
    const save = saveButton(container)

    assert.equal(save?.disabled, false)
    await act(async () => save?.click())
    assert.deepEqual(saved, [{ memberAllowList: ['owner'] }])
  })
})
