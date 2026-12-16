import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

let allowList = ['owner']
let ownerUserId: string | undefined = 'owner'
let me = 'viewer'
let role = 'MEMBER'
const saved: unknown[] = []

mock.module('../api', () => ({
  api: {
    atlasGetAwsAccountAccess: async () => ({ ownerUserId, memberAllowList: allowList }),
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

const LEGACY =
  'Only some members can use this role. Share it with the team so every member except Viewers can use it.'
const OWNER_ONLY = 'Only the member who connected it can switch it to a personal connector.'

for (const [who, userId, teamRole] of [
  ['another member', 'viewer', 'MEMBER'],
  ['an admin', 'admin', 'ADMINISTRATOR'],
] as const) {
  test(`${who} sees nothing of someone else's personal connector`, async () => {
    allowList = ['owner']
    me = userId
    role = teamRole
    await withSection((container) => {
      assert.equal(container.textContent, '')
    })
  })
}

test('an admin sees a shared connector without switching it to personal', async () => {
  allowList = ['*']
  me = 'admin'
  role = 'ADMINISTRATOR'
  await withSection((container) => {
    assert.ok(container.textContent.includes('Shared connector'), container.textContent)
    assert.ok(container.textContent.includes(OWNER_ONLY), container.textContent)
    assert.deepEqual(buttons(container), [])
  })
})

test('an admin can switch a list of chosen members to a shared connector', async () => {
  allowList = ['owner', 'viewer']
  me = 'admin'
  role = 'ADMINISTRATOR'
  await withSection((container) => {
    assert.ok(container.textContent.includes(LEGACY), container.textContent)
    assert.deepEqual(buttons(container), ['Switch to shared connector'])
  })
})

test('the owner can switch a list of chosen members to either type', async () => {
  allowList = ['owner', 'viewer']
  me = 'owner'
  role = 'MEMBER'
  await withSection((container) => {
    assert.ok(container.textContent.includes(LEGACY), container.textContent)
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
    assert.ok(container.textContent.includes('Only you can use this role'))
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

test('the owner switches their shared connector back to personal after confirming', async () => {
  allowList = ['*']
  me = 'owner'
  role = 'MEMBER'
  saved.length = 0
  await withSection(async (container) => {
    assert.ok(!container.textContent.includes(OWNER_ONLY), container.textContent)
    await click(container, 'Switch to personal connector')
    assert.ok(
      container.textContent.includes('Only you will be able to use this role'),
      container.textContent,
    )
    await click(container, 'Switch to personal connector', '[role="alertdialog"]')
    assert.deepEqual(saved, [{ memberAllowList: ['owner'] }])
    assert.ok(container.textContent.includes('Personal connector'), container.textContent)
  })
})

test('an admin sees an unowned emptied list as not in use, and can switch it either way', async () => {
  allowList = []
  ownerUserId = undefined
  me = 'admin'
  role = 'ADMINISTRATOR'
  try {
    await withSection((container) => {
      assert.ok(container.textContent.includes('Not in use'), container.textContent)
      assert.ok(container.textContent.includes('No one can use this role'), container.textContent)
      assert.ok(!container.textContent.includes('Only you can use'), container.textContent)
      assert.deepEqual(buttons(container), [
        'Switch to shared connector',
        'Switch to personal connector',
      ])
    })
  } finally {
    ownerUserId = 'owner'
  }
})

test('switching a connector not in use says no one loses access', async () => {
  allowList = []
  ownerUserId = undefined
  me = 'admin'
  role = 'ADMINISTRATOR'
  saved.length = 0
  try {
    await withSection(async (container) => {
      await click(container, 'Switch to personal connector')
      const dialog = container.querySelector('[role="alertdialog"]')?.textContent ?? ''

      assert.ok(
        dialog.includes(
          'Only you will be able to use this role, including from your Bots and tasks.',
        ),
        dialog,
      )
      assert.ok(!dialog.includes('lose access'), dialog)
      await click(container, 'Switch to personal connector', '[role="alertdialog"]')
      assert.deepEqual(saved, [{ memberAllowList: ['admin'] }])
    })
    allowList = []
    await withSection(async (container) => {
      await click(container, 'Switch to shared connector')
      const dialog = container.querySelector('[role="alertdialog"]')?.textContent ?? ''

      assert.ok(dialog.includes('You can switch it to a personal connector later.'), dialog)
      assert.ok(!dialog.includes('switch it back'), dialog)
    })
  } finally {
    ownerUserId = 'owner'
  }
})
