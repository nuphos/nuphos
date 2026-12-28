import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'

import { Window } from 'happy-dom'

import { EXPORT_POLICY, exportArtifact } from '../components/agent/artifacts/artifactExport.ts'

import { TEAM_BOARD_EXPORT_READ_ONLY, teamBoardExportVersion } from './teamBoardExport.ts'

import type { TeamBoardItem } from '../api/team-board-types.ts'

const items: TeamBoardItem[] = [
  { id: 'a', version: 3, data: { title: 'Ship </script><script>window.broken=1</script>' } },
  { id: 'b', version: 1, data: { title: 'Review <!-- "notes" \\ \u2028' } },
]
const page = `<!doctype html><html><head><title>Old</title>
<link rel="stylesheet" href="https://cdn.example/app.css"></head>
<body><ul id="list"></ul><script>window.ran=window.nuphos.board.items.list()</script></body></html>`
const board = { id: 'board-1', title: 'Launch <plan>', html: page }
const offline = () => Promise.resolve(null)

type SavedBoard = {
  id: string
  theme: string
  onChange: (callback: () => void) => () => void
  onTheme: (callback: () => void) => () => void
  items: {
    list: () => Promise<TeamBoardItem[]>
    get: (id: string) => Promise<TeamBoardItem>
    create: (data: unknown) => Promise<unknown>
    update: (id: string, version: number, data: unknown) => Promise<unknown>
    remove: (id: string, version: number) => Promise<unknown>
  }
}

/** Runs the saved file's inline scripts in order, as a browser with no Nuphos around it would. */
function open(html: string) {
  const dataset: Record<string, string> = {}
  const window: { nuphos?: { board: SavedBoard }; ran?: Promise<TeamBoardItem[]>; broken?: 1 } = {}
  const context = vm.createContext({ window, document: { documentElement: { dataset } } })

  for (const [, source = ''] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    // eslint-disable-next-line sonarjs/code-eval -- the saved file's own scripts are what is under test
    vm.runInContext(source, context)
  }
  assert.ok(window.nuphos)

  return { window, dataset, board: window.nuphos.board }
}

const code = (error: unknown) => (error as { code?: string }).code
const readOnly = (error: unknown) => code(error) === TEAM_BOARD_EXPORT_READ_ONLY
/** A value the page's realm made, as one of this realm's own to compare. */
const plain = async <T>(value: Promise<T> | undefined) =>
  JSON.parse(JSON.stringify(await value)) as T

test('a Board saves as one offline file named after its title', async () => {
  const fetched: string[] = []
  const file = await exportArtifact(teamBoardExportVersion(board, items, 'light'), (url) => {
    fetched.push(url)

    return Promise.resolve({
      contentType: 'text/css',
      bytes: new TextEncoder().encode('ul{color:red}'),
    })
  })

  assert.equal(file.fileName, 'launch-plan.html')
  assert.equal(file.mimeType, 'text/html')
  assert.deepEqual(file.missing, [])
  assert.deepEqual(fetched, ['https://cdn.example/app.css'])
  assert.ok(file.content.includes('<style>ul{color:red}</style>'))
  assert.ok(!file.content.includes('cdn.example'))
  const policy = file.content.indexOf(`content="${EXPORT_POLICY}"`)
  const bridge = file.content.indexOf('window.nuphos.board=')

  // The policy, then the snapshot, then anything the page itself runs.
  assert.ok(policy > 0 && policy < bridge)
  assert.ok(bridge < file.content.indexOf('window.ran='))
  const document = new Window().document

  document.write(file.content)
  assert.equal(document.title, 'Launch <plan>')
  assert.ok(document.body.querySelector('#list'))
})

test('the saved page reads the items it showed, with no host to ask', async () => {
  const file = await exportArtifact(teamBoardExportVersion(board, items, 'dark'), offline)
  const { window, dataset, board: saved } = open(file.content)

  assert.deepEqual(await plain(window.ran), items)
  assert.equal(window.broken, undefined)
  assert.equal(saved.id, 'board-1')
  assert.equal(saved.theme, 'dark')
  assert.equal(dataset.theme, 'dark')
  assert.deepEqual(await plain(saved.items.get('b')), items[1])
  await assert.rejects(saved.items.get('missing'), (error) => code(error) === 'not_found')
  assert.equal(typeof saved.onChange(assert.fail), 'function')
  assert.equal(typeof saved.onTheme(assert.fail), 'function')
  // What could not be inlined is reported, as for any artifact.
  assert.deepEqual(file.missing, ['https://cdn.example/app.css'])
})

test('a saved Board refuses writes and keeps its snapshot', async () => {
  const file = await exportArtifact(teamBoardExportVersion(board, items, 'light'), offline)
  const { board: saved } = open(file.content)

  await assert.rejects(saved.items.create({ title: 'New' }), readOnly)
  await assert.rejects(saved.items.update('a', 3, { title: 'Changed' }), readOnly)
  await assert.rejects(saved.items.remove('a', 3), readOnly)
  const [first] = await saved.items.list()

  assert.ok(first)
  first.data.title = 'changed by the page'
  assert.deepEqual(await plain(saved.items.list()), items)
})

test('item text that looks like markup is neither fetched nor rewritten', async () => {
  const lookalikes = [
    {
      id: 'a',
      version: 1,
      data: {
        image: '<img src="https://img.example/a.png">',
        style: "<p style='background:url(https://img.example/b.png)'>R&D</p>",
        call: "fetch('https://api.example/live')",
      },
    },
  ]
  const fetched: string[] = []
  const file = await exportArtifact(
    teamBoardExportVersion({ ...board, html: '<p>Notes</p>' }, lookalikes, 'light'),
    (url) => {
      fetched.push(url)

      return Promise.resolve(null)
    },
  )

  assert.deepEqual(fetched, [])
  assert.deepEqual(file.missing, [])
  assert.deepEqual(await plain(open(file.content).board.items.list()), lookalikes)
})
