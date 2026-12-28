import assert from 'node:assert/strict'
import test from 'node:test'

import {
  readTeamBoardLink,
  readTeamBoardRequest,
  TEAM_BOARD_CSP,
  TEAM_BOARD_FRAME_SANDBOX,
  teamBoardSrcDoc,
} from './teamBoardSandbox.ts'

test('the CSP and bridge run before anything the board loads', () => {
  const doc = teamBoardSrcDoc(
    '<!doctype html><html><head><script>go()</script></head></html>',
    'n1',
  )
  const csp = doc.indexOf('Content-Security-Policy')
  const bridge = doc.indexOf('window.nuphos.board=board')

  assert.ok(csp > 0 && csp < bridge)
  assert.ok(bridge < doc.indexOf('go()'))
  assert.ok(doc.includes('"n1"'))
})

test('a board page reaches no network', () => {
  assert.match(TEAM_BOARD_CSP, /connect-src 'none'/)
  assert.match(TEAM_BOARD_CSP, /default-src 'none'/)
})

test('a board page cannot open a window itself; links are reported to the host', () => {
  assert.doesNotMatch(
    TEAM_BOARD_FRAME_SANDBOX,
    /allow-popups|allow-top-navigation|allow-same-origin/,
  )
  const doc = teamBoardSrcDoc('<a href="https://example.com" target="_blank">x</a>', 'n5')

  assert.match(doc, /nuphosArtifact:channel,type:'open'/)
  assert.match(doc, /var channel="n5"/)
})

const openMessage = (message: unknown, channel = 'n4') => ({
  nuphosArtifact: channel,
  type: 'open',
  message,
})

test('only web links from this document are opened', () => {
  assert.equal(
    readTeamBoardLink(openMessage('https://example.com/a?b=1'), 'n4'),
    'https://example.com/a?b=1',
  )
  assert.equal(readTeamBoardLink(openMessage('HTTP://Example.com'), 'n4'), 'http://example.com/')
  assert.equal(readTeamBoardLink(openMessage('https://example.com', 'other'), 'n4'), null)
  for (const url of [
    'mailto:a@example.com',
    'data:text/html,<p>x</p>',
    'file:///etc/hosts',
    'nuphos://x',
  ])
    assert.equal(readTeamBoardLink(openMessage(url), 'n4'), null, url)
  assert.equal(
    readTeamBoardLink(openMessage(`https://example.com/${'a'.repeat(3000)}`), 'n4'),
    null,
  )
  assert.equal(
    readTeamBoardLink(
      { nuphosArtifact: 'n4', type: 'click', message: 'https://example.com' },
      'n4',
    ),
    null,
  )
  assert.equal(readTeamBoardLink(null, 'n4'), null)
})

test('a fragment gets a document around it', () => {
  const doc = teamBoardSrcDoc('<p>hi</p>', 'n2')

  assert.ok(doc.startsWith('<!doctype html>'))
  assert.match(doc, /<\/head><p>hi<\/p>$/)
})

test('only known calls are read', () => {
  assert.deepEqual(readTeamBoardRequest({ id: 1, op: 'list' }), { id: 1, op: 'list', args: [] })
  assert.deepEqual(readTeamBoardRequest({ id: 2, op: 'update', args: ['a', 1, {}] }), {
    id: 2,
    op: 'update',
    args: ['a', 1, {}],
  })
  assert.equal(readTeamBoardRequest({ id: 3, op: 'confirmWake' }), null)
  assert.equal(readTeamBoardRequest({ id: '4', op: 'list' }), null)
  assert.equal(readTeamBoardRequest(null), null)
})

test('the bridge queues calls until the port arrives, then resolves and rejects them', async () => {
  const { runInNewContext } = await import('node:vm')
  const doc = teamBoardSrcDoc('<p>x</p>', 'n3')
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

  runInNewContext(bridge ?? '', {
    window,
    parent,
    document: { documentElement: { dataset: {} } },
    setTimeout,
    Promise,
    Error,
  })
  const board = (window.nuphos as { board: Record<string, never> }).board as {
    id: string | null
    items: { list(): Promise<unknown>; update(...a: unknown[]): Promise<unknown> }
    onChange(cb: (items: unknown) => void): () => void
  }
  const listed = board.items.list()
  const updated = board.items.update('i1', 1, { a: 1 })
  const woken = (window.nuphos as { wake(...a: unknown[]): Promise<unknown> }).wake('Go', ['i1'])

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
    ['list', 'update', 'wake'],
  )
  assert.deepEqual([...sent[2].args], ['Go', ['i1']])
  let changed: unknown = null

  board.onChange((items) => {
    changed = items
  })
  port.onmessage?.({ data: { type: 'result', id: sent[0].id, ok: true, value: [] } })
  port.onmessage?.({
    type: 'x',
    data: { type: 'result', id: sent[1].id, ok: false, error: { code: 'c', message: 'm' } },
  } as never)
  port.onmessage?.({ data: { type: 'result', id: sent[2].id, ok: true, value: 'receipt' } })
  port.onmessage?.({ data: { type: 'change', items: [1] } })
  assert.deepEqual(await listed, [])
  assert.equal(await woken, 'receipt')
  await assert.rejects(updated, (e: { code?: string }) => e.code === 'c')
  assert.deepEqual(changed, [1])
})
