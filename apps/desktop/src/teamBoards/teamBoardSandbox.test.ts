import assert from 'node:assert/strict'
import test from 'node:test'

import { readTeamBoardRequest, TEAM_BOARD_CSP, teamBoardSrcDoc } from './teamBoardSandbox.ts'

test('the CSP and bridge run before anything the board loads', () => {
  const doc = teamBoardSrcDoc(
    '<!doctype html><html><head><script>go()</script></head></html>',
    'n1',
    'light',
  )
  const csp = doc.indexOf('Content-Security-Policy')
  const bridge = doc.indexOf('window.nuphos.board=board')

  assert.ok(csp > 0 && csp < bridge)
  assert.ok(bridge < doc.indexOf('go()'))
  assert.ok(doc.includes('"n1"'))
})

test('a page starts in the app theme, on the sheet, until its own styles say otherwise', () => {
  const doc = teamBoardSrcDoc('<style>body{color:red}</style><p>x</p>', 'n4', 'dark')
  const defaults = doc.indexOf(':where(:root){background:transparent}')

  assert.ok(defaults > 0, 'no background of its own: the sheet under the frame shows')
  assert.ok(defaults < doc.indexOf('body{color:red}'), "the page's own rules come later and win")
  assert.match(doc, /:where\(:root\[data-theme="dark"\]\)\{color-scheme:dark\}/)
  assert.ok(doc.includes('var board={id:null,theme:"dark"};'))
  assert.ok(doc.includes('document.documentElement.dataset.theme=board.theme;'))
})

test('a board page reaches no network', () => {
  assert.match(TEAM_BOARD_CSP, /connect-src 'none'/)
  assert.match(TEAM_BOARD_CSP, /default-src 'none'/)
})

test('a fragment gets a document around it', () => {
  const doc = teamBoardSrcDoc('<p>hi</p>', 'n2', 'light')

  assert.ok(doc.startsWith('<!doctype html>'))
  assert.ok(doc.includes('<body><p>hi</p></body>'))
})

test('only known calls are read', () => {
  assert.deepEqual(readTeamBoardRequest({ id: 1, op: 'list' }), { id: 1, op: 'list', args: [] })
  assert.deepEqual(readTeamBoardRequest({ id: 2, op: 'update', args: ['a', 1, {}] }), {
    id: 2,
    op: 'update',
    args: ['a', 1, {}],
  })
  assert.equal(readTeamBoardRequest({ id: 3, op: 'wake' }), null)
  assert.equal(readTeamBoardRequest({ id: '4', op: 'list' }), null)
  assert.equal(readTeamBoardRequest(null), null)
})

test('the bridge queues calls until the port arrives, then resolves and rejects them', async () => {
  const { runInNewContext } = await import('node:vm')
  const doc = teamBoardSrcDoc('<p>x</p>', 'n3', 'light')
  const scripts = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const bridge = scripts.find((s) => s.includes('window.nuphos.board'))
  const handlers: ((e: unknown) => void)[] = []
  const parent = {}
  const window: Record<string, unknown> = {
    addEventListener: (type: string, cb: (e: unknown) => void) => {
      if (type === 'message') handlers.push(cb)
    },
  }
  const sent: { id: number; op: string; args: unknown[] }[] = []
  const port: { onmessage?: (e: { data: unknown }) => void; postMessage: (m: never) => void } = {
    postMessage: (m) => sent.push(m),
  }

  const document = { documentElement: { dataset: {} } }

  runInNewContext(bridge ?? '', {
    window,
    parent,
    document,
    setTimeout,
    Promise,
    Error,
  })
  assert.equal(
    (document.documentElement.dataset as { theme?: string }).theme,
    'light',
    'the page has its theme before the port arrives',
  )
  const board = (window.nuphos as { board: Record<string, never> }).board as {
    id: string | null
    items: { list(): Promise<unknown>; update(...a: unknown[]): Promise<unknown> }
    onChange(cb: (items: unknown) => void): () => void
  }
  const listed = board.items.list()
  const updated = board.items.update('i1', 1, { a: 1 })

  assert.equal(sent.length, 0)
  // A message from anything but the parent, or with another nonce, is ignored.
  handlers[0]({ source: {}, data: { nuphosBoard: 'n3' }, ports: [port] })
  handlers[0]({ source: parent, data: { nuphosBoard: 'x' }, ports: [port] })
  assert.equal(sent.length, 0)
  handlers[0]({
    source: parent,
    data: { nuphosBoard: 'n3', boardId: 'b1', theme: 'dark' },
    ports: [port],
  })
  assert.equal(board.id, 'b1')
  assert.deepEqual(
    sent.map((m) => m.op),
    ['list', 'update'],
  )
  let changed: unknown = null

  board.onChange((items) => {
    changed = items
  })
  port.onmessage?.({ data: { type: 'result', id: sent[0].id, ok: true, value: [] } })
  port.onmessage?.({
    type: 'x',
    data: { type: 'result', id: sent[1].id, ok: false, error: { code: 'c', message: 'm' } },
  } as never)
  port.onmessage?.({ data: { type: 'change', items: [1] } })
  assert.deepEqual(await listed, [])
  await assert.rejects(updated, (e: { code?: string }) => e.code === 'c')
  assert.deepEqual(changed, [1])
})
