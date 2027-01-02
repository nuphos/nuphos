import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeQuota } from '../../types/runtime'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { RuntimeUsageBar, RuntimeUsageRows } = await import('./RuntimeUsageBar')
const { RuntimeUsageLine } = await import('./RuntimeUsageLine')
const { createRoot } = await import('react-dom/client')

const soon = () => new Date(Date.now() + 2 * 3_600_000 + 60_000).toISOString()
const quota = (usedPercent: number): RuntimeQuota => ({
  runtimeId: 'rt-1',
  provider: 'claude-code',
  fetchedAt: '2026-11-19T10:00:00Z',
  available: true,
  windows: [{ id: 'five_hour', label: '5-hour', hours: 5, usedPercent, resetsAt: soon() }],
})
/** The width and model the backend sends with a window of this label. */
const fields = (label: string) => {
  const parts = label.split(' · ')
  let hours = parts.includes('5-hour') ? 5 : undefined

  if (parts.includes('Weekly')) hours = 168
  const scope = parts.find((part) => part !== 'Weekly' && part !== '5-hour')

  return hours ? { hours, scope } : {}
}

const windows = (...used: [string, string, number][]): RuntimeQuota => ({
  ...quota(0),
  windows: used.map(([id, label, usedPercent]) => ({
    id,
    label,
    ...fields(label),
    usedPercent,
    resetsAt: soon(),
  })),
})

async function render(node: ReturnType<typeof createElement>) {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(node))

  return { container, unmount: () => act(() => root.unmount()) }
}

/** The classes of the element that reads when the window resets. */
async function resetClasses(usedPercent: number) {
  const { container, unmount } = await render(
    createElement(RuntimeUsageBar, { quota: quota(usedPercent) }),
  )

  try {
    const text = [...container.querySelectorAll('span')].find(
      (span) => span.children.length === 0 && /2h 1m/u.test(span.textContent ?? ''),
    )

    assert.ok(text, 'the reset is shown')

    return `${text.className} ${text.parentElement?.className ?? ''}`
  } finally {
    await unmount()
  }
}

test("in a runtime picker's single bar, a used-up window's reset reads in red", async () => {
  const classes = await resetClasses(100)

  assert.match(classes, /\btext-error\b/u)
  assert.doesNotMatch(classes, /\btext-tertiary\b/u)
})

const claude = windows(
  ['five_hour', '5-hour', 0],
  ['seven_day', 'Weekly', 82],
  ['seven_day_opus', 'Weekly · Opus', 88],
)

test('a runtime shows its 5-hour and weekly windows on a line each, with the others left out', async () => {
  const { container, unmount } = await render(createElement(RuntimeUsageRows, { quota: claude }))

  try {
    const text = container.textContent ?? ''

    assert.match(text, /5h.*100%.*2h 1m/u)
    assert.match(text, /Week.*18%.*2h 1m/u)
    assert.doesNotMatch(text, /Opus|12%/u)
    assert.equal(container.querySelectorAll('[role="progressbar"]').length, 2)
  } finally {
    await unmount()
  }
})

test('in a box of unknown width the gauge gives way first, then the names, never the reset', async () => {
  const { container, unmount } = await render(createElement(RuntimeUsageRows, { quota: claude }))

  try {
    const grid = container.querySelector('span.grid')?.className ?? ''

    assert.match(
      grid,
      /grid-cols-\[minmax\(0,max-content\)_minmax\(1\.5rem,1fr\)_auto_max-content\]/u,
    )
    assert.doesNotMatch(grid, /\b\d+rem_/u, 'no fixed column width')
    // The tooltip's wrapper is shrink-to-fit unless told otherwise, which pins the gauge to its floor.
    assert.match(grid, /\bflex-1\b/u)
    assert.match(
      container.querySelector('span.grid')?.parentElement?.className ?? '',
      /\bw-full\b/u,
    )
  } finally {
    await unmount()
  }
})

test('a window with 20% or less left turns orange and a used-up one red', async () => {
  const { container, unmount } = await render(
    createElement(RuntimeUsageRows, {
      quota: windows(['primary', '5-hour', 80], ['secondary', 'Weekly', 100]),
    }),
  )

  try {
    const cell = (text: string) =>
      [...container.querySelectorAll('span')].find((span) => span.textContent === text)

    assert.match(cell('20%')?.className ?? '', /\btext-warning\b/u)
    assert.match(cell('0%')?.className ?? '', /\btext-error\b/u)
  } finally {
    await unmount()
  }
})

test('a nearly used-up window is red but keeps its figure and shows no reset in the chip', async () => {
  const { container, unmount } = await render(
    createElement(RuntimeUsageBar, { quota: quota(96), chip: true }),
  )

  try {
    const cell = [...container.querySelectorAll('span')].find((span) => span.textContent === '4%')

    assert.match(cell?.className ?? '', /\btext-error\b/u)
    assert.doesNotMatch(container.textContent ?? '', /2h 1m/u)
  } finally {
    await unmount()
  }
})

test('a runtime with no 5-hour or weekly window shows its one window under its own name', async () => {
  const { container, unmount } = await render(
    createElement(RuntimeUsageRows, { quota: windows(['period', 'Monthly', 45]) }),
  )

  try {
    assert.match(container.textContent ?? '', /Month.*55%/u)
    assert.equal(container.querySelectorAll('[role="progressbar"]').length, 1)
  } finally {
    await unmount()
  }
})

test('the composer chip drops the looser window when narrow and adds the reset of a used-up one', async () => {
  const { container, unmount } = await render(
    createElement(RuntimeUsageBar, {
      quota: windows(['primary', '5-hour', 0], ['secondary', 'Weekly', 100]),
      chip: true,
    }),
  )

  try {
    const lines = [...container.querySelectorAll('span')].filter(
      (span) =>
        /^(5h|Week)/u.test(span.textContent ?? '') && span.className.includes('whitespace-nowrap'),
    )
    const hides = (name: string) =>
      lines.find((line) => line.textContent?.startsWith(name))?.className.includes('hidden')

    assert.equal(hides('Week'), false, 'the used-up window stays when narrow')
    assert.equal(hides('5h'), true, 'the looser one waits for room')
    assert.match(container.textContent ?? '', /Week.*0%.*2h 1m/u)
    assert.equal(
      (container.textContent ?? '').match(/2h 1m/gu)?.length,
      1,
      'only the used-up reset',
    )
  } finally {
    await unmount()
  }
})

test('a window with no line of its own never decides which line the narrow chip keeps', async () => {
  const { container, unmount } = await render(
    createElement(RuntimeUsageBar, {
      quota: windows(
        ['primary', '5-hour', 0],
        ['secondary', 'Weekly', 82],
        ['opus', 'Weekly · Opus', 88],
      ),
      chip: true,
    }),
  )

  try {
    const hides = (name: string) =>
      [...container.querySelectorAll('span')]
        .find(
          (span) =>
            span.textContent?.startsWith(name) && span.className.includes('whitespace-nowrap'),
        )
        ?.className.includes('hidden')

    assert.equal(hides('Week'), false, 'the tighter line of the two stays')
    assert.equal(hides('5h'), true)
  } finally {
    await unmount()
  }
})

test("OpenCode Go's rolling window is its session line", async () => {
  const { container, unmount } = await render(
    createElement(RuntimeUsageRows, {
      quota: windows(
        ['rolling', 'Rolling window', 10],
        ['weekly', 'Weekly', 25],
        ['monthly', 'Monthly', 5],
      ),
    }),
  )

  try {
    assert.match(container.textContent ?? '', /Roll.*90%.*Week.*75%/u)
    assert.doesNotMatch(container.textContent ?? '', /95%/u)
    assert.doesNotMatch(container.textContent ?? '', /Rolling/u, 'the rolling window is no model')
  } finally {
    await unmount()
  }
})

const antigravity = (...used: Parameters<typeof windows>): RuntimeQuota => ({
  ...windows(...used),
  provider: 'antigravity',
})
const gemini = antigravity(
  ['gemini-5h', 'Gemini · 5-hour', 13.3],
  ['gemini-weekly', 'Gemini · Weekly', 14.7],
  ['3p-5h', 'Claude & GPT · 5-hour', 100],
  ['3p-weekly', 'Claude & GPT · Weekly', 30],
)

test('a runtime that meters per model reads its tightest 5h and Week windows, named by model', async () => {
  const { container, unmount } = await render(createElement(RuntimeUsageRows, { quota: gemini }))

  try {
    assert.match(container.textContent ?? '', /5h Claude & GPT.*0%.*Week Claude & GPT.*70%/u)
    assert.doesNotMatch(container.textContent ?? '', /Gemini/u)
  } finally {
    await unmount()
  }
})

test('with its model known, a runtime reads the usage that model draws on', async () => {
  const text = async (node: ReturnType<typeof createElement>) => {
    const { container, unmount } = await render(node)

    try {
      return container.textContent ?? ''
    } finally {
      await unmount()
    }
  }

  for (const chip of [
    (model: string) => createElement(RuntimeUsageBar, { quota: gemini, model, chip: true }),
    (model: string) => createElement(RuntimeUsageRows, { quota: gemini, model }),
  ]) {
    const onGemini = await text(chip('gemini-3-pro'))

    assert.match(onGemini, /5h Gemini.*86%.*Week Gemini.*85%/u)
    assert.doesNotMatch(onGemini, /Claude/u)
    assert.match(await text(chip('claude-opus')), /5h Claude & GPT.*0%.*Week Claude & GPT.*70%/u)
  }
})

test('a 5h and a Week window from different models each name their own model', async () => {
  const { container, unmount } = await render(
    createElement(RuntimeUsageRows, {
      quota: windows(
        ['gemini-5h', 'Gemini · 5-hour', 40],
        ['3p-weekly', 'Claude & GPT · Weekly', 10],
      ),
    }),
  )

  try {
    assert.match(container.textContent ?? '', /5h Gemini.*60%.*Week Claude & GPT.*90%/u)
  } finally {
    await unmount()
  }
})

test('Claude keeps its general Weekly line while a model has a tighter one', async () => {
  const { container, unmount } = await render(
    createElement(RuntimeUsageRows, {
      quota: windows(
        ['five_hour', '5-hour', 20],
        ['seven_day', 'Weekly', 18],
        ['seven_day_opus', 'Weekly · Opus', 88],
      ),
    }),
  )

  try {
    assert.match(container.textContent ?? '', /5h.*80%.*Week.*82%/u)
    assert.doesNotMatch(container.textContent ?? '', /Opus/u)
  } finally {
    await unmount()
  }
})

/** A picker row's usage as it reads, with what a screen reader hears. */
async function usageLine(runtimeQuota: RuntimeQuota, unreported?: boolean) {
  const { container, unmount } = await render(
    createElement(RuntimeUsageLine, { quota: runtimeQuota, unreported }),
  )

  try {
    const cells = [...container.querySelectorAll('span')]

    return {
      text: container.textContent,
      gauges: container.querySelectorAll('[role="progressbar"]').length,
      spoken: container.querySelector('[role="img"]')?.getAttribute('aria-label'),
      share: cells.find((span) => /^\d+%$/u.test(span.textContent ?? ''))?.className ?? '',
      classes: cells.map((span) => span.className).join(' '),
    }
  } finally {
    await unmount()
  }
}

test("a picker row reads its tightest window's name and share, the share in a column of its own", async () => {
  const line = await usageLine(claude)

  assert.equal(line.text, 'Week18%')
  assert.equal(line.gauges, 0)
  assert.match(line.share, /\bw-\[5ch\]/u)
  assert.match(line.share, /\btext-right\b/u)
  assert.match(line.share, /\btext-warning\b/u)
  assert.match(line.spoken ?? '', /^Weekly: 18% left · /u)
})

test('a used-up picker row reads only its reset, and never in red', async () => {
  const line = await usageLine(windows(['primary', '5-hour', 38], ['secondary', 'Weekly', 100]))

  assert.equal(line.text, '2h 1m')
  assert.match(line.classes, /\btext-tertiary\b/u)
  assert.doesNotMatch(line.classes, /\btext-error\b/u)
  assert.match(line.spoken ?? '', /^Weekly: 0% left · /u)
})

test('a used-up picker row with no known reset still says it has nothing left', async () => {
  const used = windows(['secondary', 'Weekly', 100])
  const line = await usageLine({
    ...used,
    windows: used.windows.map((window) => ({ ...window, resetsAt: null })),
  })

  assert.equal(line.text, 'Week0%')
  assert.doesNotMatch(line.classes, /\btext-error\b/u)
})

test('a picker row that meters per model names the family with the most left', async () => {
  // Gemini's tightest window, not Claude and GPT's used-up one.
  assert.equal((await usageLine(gemini)).text, 'Week Gemini85%')
  const spent = antigravity(
    ['gemini-weekly', 'Gemini · Weekly', 100],
    ['3p-5h', 'Claude & GPT · 5-hour', 100],
  )

  assert.equal((await usageLine(spent)).text, '2h 1m')
})

test('a picker row with no usage says so only when asked to', async () => {
  const none = { ...windows(), available: false }

  assert.equal((await usageLine(none)).text, '')
  assert.equal((await usageLine(none, true)).text, 'Usage not reported')
})
