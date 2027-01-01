import assert from 'node:assert/strict'

import { afterAll, mock, spyOn, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

// The app is in Traditional Chinese on a computer set to English.
const APP_LANGUAGE = 'zh-TW'
const COMPUTER_LANGUAGE = 'en-US'

const entry = {
  slug: 'sample',
  title: 'Sample entry',
  summary: '',
  date: '2026-08-12',
  coverUrl: '',
  url: 'https://nuphos.ai/changelog/sample',
}

const unsubscribe = () => null
let openedInBrowser: string[] = []

mock.module('../api', () => ({
  api: {
    onChangelogStatus: () => unsubscribe,
    changelogGetState: () => Promise.resolve({ kind: 'ready', entries: [entry] }),
    onUpdaterStatus: () => unsubscribe,
    updaterGetState: () => Promise.resolve({ kind: 'idle' }),
    appOpenExternal: (url: string) => {
      openedInBrowser.push(url)

      return Promise.resolve()
    },
  },
}))

// Development only, and loads the analytics SDK.
mock.module('../devtools/palette', () => ({ DevPalette: () => null }))

const Box = ({ children }: { children?: ReactNode }) => createElement('div', null, children)

mock.module('./ui/menu', () => ({
  Menu: Box,
  MenuContent: Box,
  MenuGroup: Box,
  MenuGroupLabel: Box,
  MenuTrigger: Box,
  MenuSeparator: () => null,
  MenuItem: (props: { children: ReactNode; hint?: ReactNode; onClick?: () => void }) =>
    createElement(
      'button',
      { type: 'button', onClick: props.onClick },
      props.children,
      createElement('span', { 'data-hint': true }, props.hint),
    ),
}))

const dom = new Window()

dom.localStorage.setItem('nuphos.locale', APP_LANGUAGE)
const domGlobals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  Element: dom.Element,
  Node: dom.Node,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}
const originals = Object.keys(domGlobals).map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
)

for (const [key, value] of Object.entries(domGlobals))
  Object.defineProperty(globalThis, key, { configurable: true, value })

// A date formatted without a language takes the computer's, whichever machine runs this.
const format = Date.prototype.toLocaleDateString
const computerLanguage = spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (
  this: Date,
  language?: Intl.LocalesArgument,
  options?: Intl.DateTimeFormatOptions,
) {
  return format.call(this, language ?? COMPUTER_LANGUAGE, options)
})

const { SidebarHelpMenu } = await import('./sidebar/help-menu')

afterAll(async () => {
  computerLanguage.mockRestore()
  await dom.happyDOM.close()
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
})

async function renderHelpMenu() {
  openedInBrowser = []
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(async () => root.render(createElement(SidebarHelpMenu)))
  const item = Array.from(container.querySelectorAll('button')).find((button) =>
    button.textContent.includes(entry.title),
  )

  assert.ok(item, 'the entry is listed')

  return {
    container,
    item,
    unmount: async () => {
      await act(() => root.unmount())
      container.remove()
    },
  }
}

async function openReader() {
  const menu = await renderHelpMenu()

  await act(async () => menu.item.click())
  const reader = dom.document.querySelector('[role="dialog"]')

  assert.ok(reader, 'the reader is open')

  return { ...menu, reader, text: reader.textContent }
}

test("the What's new list dates entries in the app's language", async () => {
  const menu = await renderHelpMenu()

  try {
    assert.equal(menu.item.querySelector('[data-hint]')?.textContent, '8月12日')
  } finally {
    await menu.unmount()
  }
})

test("the What's new reader dates its entry in the app's language", async () => {
  const menu = await openReader()

  try {
    assert.match(menu.text, /8月12日/)
  } finally {
    await menu.unmount()
  }
})

// Set here, so the result does not depend on the time zone of the machine running the tests.
for (const timeZone of ['America/Los_Angeles', 'UTC', 'Asia/Taipei'])
  test(`the What's new list and reader show the entry's own day in ${timeZone}`, async () => {
    const original = Intl.DateTimeFormat().resolvedOptions().timeZone

    process.env.TZ = timeZone
    try {
      assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, timeZone)
      const menu = await openReader()

      try {
        assert.equal(menu.item.querySelector('[data-hint]')?.textContent, '8月12日')
        assert.match(menu.text, /8月12日/)
      } finally {
        await menu.unmount()
      }
    } finally {
      process.env.TZ = original
    }
  })

test("the What's new reader still dates an entry whose date has a time", async () => {
  const { date } = entry

  entry.date = '2026-08-12T12:00:00Z'
  try {
    const menu = await openReader()

    try {
      assert.match(menu.text, /8月12日/)
    } finally {
      await menu.unmount()
    }
  } finally {
    entry.date = date
  }
})

test("the What's new reader and its browser link name the language of the page", async () => {
  const menu = await openReader()

  try {
    const page = 'https://nuphos.ai/zh-TW/changelog/sample?lang=zh-TW'
    const button =
      menu.reader.querySelector<HTMLButtonElement>('[title="在瀏覽器中開啟這則更新日誌"]')

    assert.equal(menu.reader.querySelector('webview')?.getAttribute('src'), `${page}&embed=1`)
    assert.ok(button, 'the browser link is shown')
    await act(async () => button.click())
    assert.deepEqual(openedInBrowser, [page])
  } finally {
    await menu.unmount()
  }
})

test('the full changelog link names the language of the page', async () => {
  const menu = await renderHelpMenu()

  try {
    const link = Array.from(menu.container.querySelectorAll('button')).find((button) =>
      button.textContent.includes('完整更新日誌'),
    )

    assert.ok(link, 'the link is listed')
    await act(async () => link.click())
    assert.deepEqual(openedInBrowser, ['https://nuphos.ai/zh-TW/changelog?lang=zh-TW'])
  } finally {
    await menu.unmount()
  }
})
