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
// The real dialog portals out of the container; this keeps it inline.
mock.module('./ConfirmDialog', () => ({
  ConfirmDialog: (props: {
    open: boolean
    title: string
    description: string
    confirmLabel: string
    onConfirm: () => Promise<void>
  }) =>
    props.open
      ? createElement(
          'div',
          { role: 'alertdialog' },
          createElement('h3', null, props.title),
          createElement('p', null, props.description),
          createElement('button', { onClick: () => void props.onConfirm() }, props.confirmLabel),
        )
      : null,
}))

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

function buttons(container: HTMLElement) {
  return [...container.querySelectorAll('button')].map((button) => button.textContent)
}

function click(container: HTMLElement, label: string, scope = 'section') {
  const button = [...container.querySelectorAll(`${scope} button`)].find(
    (item) => item.textContent === label,
  ) as HTMLButtonElement | undefined

  assert.ok(button, `No ${label} button in ${buttons(container).join(', ')}`)

  return act(async () => button.click())
}

const RETIRED =
  'Limiting a connector to chosen members is no longer available. Switch it to a personal or shared connector.'

for (const [name, list, status, hint] of [
  [
    'personal',
    ['owner'],
    'Personal connector',
    'Only its owner can switch it to a shared connector.',
  ],
  [
    'shared',
    ['*'],
    'Shared connector',
    'Only team administrators can switch it to a personal connector.',
  ],
  [
    'shared with chosen members',
    ['owner', 'viewer'],
    'Shared connector (limited to chosen members)',
    'Only team administrators can switch it to a personal connector.',
  ],
] as const) {
  test(`a non-owner member sees a ${name} binding read-only`, async () => {
    allowList = [...list]
    me = 'viewer'
    role = 'MEMBER'
    await withSection((container) => {
      assert.ok(container.textContent.includes(status), container.textContent)
      assert.ok(container.textContent.includes(hint), container.textContent)
      assert.deepEqual(buttons(container), [])
    })
  })
}

test('the owner of a shared connector cannot switch it to personal', async () => {
  allowList = ['*']
  me = 'owner'
  role = 'MEMBER'
  await withSection((container) => {
    assert.ok(
      container.textContent.includes(
        'Only team administrators can switch it to a personal connector.',
      ),
    )
    assert.deepEqual(buttons(container), [])
  })
})

test('an admin can switch a list of chosen members to either type', async () => {
  allowList = ['owner', 'viewer']
  me = 'admin'
  role = 'ADMINISTRATOR'
  await withSection((container) => {
    assert.ok(container.textContent.includes(RETIRED), container.textContent)
    assert.deepEqual(buttons(container), [
      'Switch to shared connector',
      'Switch to personal connector',
    ])
  })
})

test('the owner switches a personal connector to shared after confirming', async () => {
  allowList = ['owner']
  me = 'owner'
  role = 'MEMBER'
  saved.length = 0
  await withSection(async (container) => {
    assert.deepEqual(buttons(container), ['Switch to shared connector'])
    await click(container, 'Switch to shared connector')
    assert.deepEqual(saved, [])
    assert.ok(container.textContent.includes('Switch to shared connector?'), container.textContent)
    await click(container, 'Switch to shared connector', '[role="alertdialog"]')
    assert.deepEqual(saved, [{ memberAllowList: ['*'] }])
    assert.ok(container.textContent.includes('Shared connector'), container.textContent)
    assert.equal(container.querySelector('[role="alertdialog"]'), null)
  })
})

test("an admin switches a shared connector to its owner's personal one after confirming", async () => {
  allowList = ['*']
  me = 'admin'
  role = 'ADMINISTRATOR'
  saved.length = 0
  await withSection(async (container) => {
    await click(container, 'Switch to personal connector')
    assert.ok(
      container.textContent.includes('Only Alex will be able to use this'),
      container.textContent,
    )
    await click(container, 'Switch to personal connector', '[role="alertdialog"]')
    assert.deepEqual(saved, [{ memberAllowList: ['owner'] }])
  })
})
