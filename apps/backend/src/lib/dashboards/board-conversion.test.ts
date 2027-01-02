import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, setSystemTime, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { dashboardBoard, paramsPrelude, withRunnerPins } from './board-conversion'
import { boardPageHtml } from './board-conversion-page'
import { presetWindow } from './exec/params'

import type { DashboardPanel, DashboardRangePreset, NuphosDashboard } from '@/models'

const TEAM = new ObjectId()
const AUTHOR = new ObjectId().toHexString()

const dashboard = (over: Partial<NuphosDashboard> = {}): NuphosDashboard => ({
  _id: new ObjectId(),
  teamId: TEAM,
  name: 'Spend',
  layout: [],
  timeRange: {
    periodStart: new Date('2026-03-01T00:00:00.000Z'),
    periodEnd: new Date('2026-03-31T23:59:59.999Z'),
  },
  createdBy: AUTHOR,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
})

const panel = (over: Partial<DashboardPanel> = {}): DashboardPanel => ({
  _id: new ObjectId(),
  teamId: TEAM,
  dashboardId: new ObjectId(),
  title: 'Total',
  kind: 'scalar',
  scriptVersion: 1,
  versions: [
    { version: 1, code: 'emit(params)', codeHash: 'h', authoredBy: 'agent', createdAt: new Date() },
  ],
  createdBy: AUTHOR,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
})

/** Run a script as an ES module, as the runner harness and a Board page do. Its globals
 *  stay until the returned function removes them. */
async function load(source: string, globals: object) {
  const dir = await mkdtemp(join(tmpdir(), 'board-conversion-'))

  Object.assign(globalThis, globals)
  await writeFile(join(dir, 'script.mjs'), source)
  await import(join(dir, 'script.mjs'))
  await rm(dir, { recursive: true })

  return () => {
    for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name)
  }
}

/** Run a converted script's first lines with a runner's params, at a given time. */
async function paramsAt(prelude: string, now: Date) {
  const params: Record<string, unknown> = { teamId: TEAM.toHexString() }

  setSystemTime(now)
  try {
    const unload = await load(prelude, { params })

    unload()
  } finally {
    setSystemTime()
  }

  return params
}

describe('paramsPrelude', () => {
  test('computes each rolling window as the Dashboard did', async () => {
    const presets: DashboardRangePreset[] = ['last7', 'last14', 'last30', 'thisMonth', 'prevMonth']

    for (const now of [new Date('2026-03-01T00:30:00Z'), new Date('2027-01-15T23:59:00Z')]) {
      for (const rangePreset of presets) {
        const params = await paramsAt(paramsPrelude(dashboard({ rangePreset }), panel()), now)
        const expected = presetWindow(rangePreset, now)

        expect(params.periodStart).toBe(expected.periodStart.toISOString())
        expect(params.periodEnd).toBe(expected.periodEnd.toISOString())
      }
    }
  })

  test('keeps a fixed range and the static params, which cannot replace the team', async () => {
    const staticParams = { accountId: 'a1', teamId: 'other', periodStart: 'nope' }

    const prelude = paramsPrelude(dashboard(), panel({ staticParams }))

    expect(await paramsAt(prelude, new Date())).toEqual({
      teamId: TEAM.toHexString(),
      accountId: 'a1',
      granularity: 'day',
      periodStart: '2026-03-01T00:00:00.000Z',
      periodEnd: '2026-03-31T23:59:59.999Z',
    })
  })
})

describe('dashboardBoard', () => {
  test('lists panels in layout order, each run by the member its panel ran as', () => {
    const [first, second] = [panel({ title: 'First' }), panel({ title: 'Second' })]
    const layout = [second, first].map((entry) => ({
      panelId: entry._id,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
    }))
    const source = dashboard({ layout, cadence: 'daily' })
    const board = dashboardBoard(source, [first, second], new Map())

    expect(board._id).toEqual(source._id)
    expect(board.html.indexOf('Second')).toBeLessThan(board.html.indexOf('First'))
    expect(board.items.map((item) => item.id)).toEqual(board.runners!.map((runner) => runner.id))
    expect(board.runners!.map((runner) => runner.id)).not.toContain(first._id.toHexString())
    expect(board.runners![0]).toMatchObject({ authoredBy: AUTHOR, cadence: 'daily' })
    expect(board.runners![0]!.nextRunAt).toBeInstanceOf(Date)
    expect(board.items[0]!.dataJson).toBe('{}')
  })
})

describe('withRunnerPins', () => {
  const layout = {
    team: true,
    github: [],
    panels: [
      { dashboardId: 'd', panelId: 'p' },
      { dashboardId: 'other', panelId: 'q' },
    ],
  }
  const runnerOf = new Map([['p', 'r']])

  test('leaves alone a layout with none of these pins', () => {
    expect(withRunnerPins(layout, 'other', runnerOf)).toBeNull()
  })

  test('keeps a pin as it is once the layout holds the most runner cards', () => {
    const runners = Array.from({ length: 50 }, (_, i) => ({ boardId: 'b', itemId: String(i) }))

    expect(withRunnerPins({ ...layout, runners }, 'd', runnerOf)).toBeNull()
  })
})

describe('the converted page', () => {
  test('draws every output kind, an error and a later runner without failing', async () => {
    const html = boardPageHtml([
      { id: 's', title: '</script><b>Total' },
      { id: 't', title: 'Table' },
      { id: 'c', title: 'Chart' },
      { id: 'gone', title: 'Removed' },
    ])
    const chart = (type: string, stacked: boolean) => ({
      kind: 'chart',
      type,
      stacked,
      title: 'c',
      xKey: 'day',
      series: [{ key: 'a' }, { key: 'b' }],
      data: [
        { day: '1', a: 1, b: null },
        { day: '2', a: -2, b: 3 },
      ],
    })
    const toggles: ((event: object) => void)[] = []
    const root = {
      innerHTML: '',
      addEventListener: (_: string, listener: (typeof toggles)[number]) => toggles.push(listener),
    }
    const listeners: ((items: unknown[]) => void)[] = []
    const items = [
      { id: 's', data: { output: { kind: 'scalar', value: 5 }, ranAt: '2026-01-01T00:00:00Z' } },
      {
        id: 't',
        data: {
          output: { kind: 'table', columns: [{ key: 'n' }], rows: [{ n: '<i>' }] },
          error: { kind: 'timeout', message: 'slow' },
        },
      },
      { id: 'c', data: { output: chart('bar', true) } },
      { id: 'new', data: { output: { other: 1 }, ranAt: '2026-01-01T00:00:00Z' } },
    ]
    const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'))

    expect(script).not.toContain('</script>')
    const unload = await load(script, {
      window: {
        nuphos: {
          board: {
            items: { list: () => Promise.resolve(items) },
            onChange: (listener: (typeof listeners)[number]) => listeners.push(listener),
          },
        },
      },
      document: { getElementById: () => root },
    })

    await Promise.resolve()

    expect(root.innerHTML).toContain('$5')
    expect(root.innerHTML).toContain('&#60;i&#62;')
    expect(root.innerHTML).toContain('timeout: slow')
    // The failure is the first thing on the page, above the number.
    expect(root.innerHTML.indexOf('timeout: slow')).toBeLessThan(root.innerHTML.indexOf('$5'))
    expect(root.innerHTML).toContain('<rect')
    expect(root.innerHTML).toContain('&#34;other&#34;')
    expect(root.innerHTML).not.toContain('Removed')

    for (const type of ['line', 'area']) {
      listeners[0]!([{ id: 'c', data: { output: chart(type, type === 'area') } }])
      expect(root.innerHTML).toContain('<polyline')
      expect(root.innerHTML).not.toContain('NaN')
    }
    // New data does not close a fold somebody opened.
    expect(root.innerHTML).toContain('<details data-id="c">')
    toggles[0]!({ target: { open: true, dataset: { id: 'c' } } })
    listeners[0]!([{ id: 'c', data: { output: chart('line', false) } }])
    expect(root.innerHTML).toContain('<details data-id="c" open>')
    // A chart with no points says so instead of showing its raw JSON.
    listeners[0]!([{ id: 'c', data: { output: { ...chart('line', false), data: [] } } }])
    expect(root.innerHTML).toContain('No data.')
    expect(root.innerHTML).not.toContain('<pre')
    unload()
  })
})
