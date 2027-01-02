import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import {
  nuphosAppServer,
  nuphosAppServerLine,
  nuphosTrustArgs,
} from '../image/codex-acp/app-server.mjs'

/** An adapter with a stand-in App Server: what each process was started with, sent and told. */
function adapter(folders) {
  const started = []
  const server = nuphosAppServer((args) => {
    const handlers = {}
    const process = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      stdin: { end: () => (one.ended = true) },
      kill: () => (one.killed = true),
    })
    const listen = (method) => (type, handler) => {
      handlers[type] = handler

      return { dispose: () => delete handlers[type], method }
    }
    const connection = {
      onRequest: listen('onRequest'),
      onNotification: listen('onNotification'),
      onUnhandledNotification: (handler) => listen('onUnhandledNotification')('*', handler),
      sendRequest: async (method, params) => {
        one.sent.push([method, params])

        return one
      },
    }
    const one = { args, process, connection, handlers, sent: [] }

    started.push(one)

    return one
  }, folders)

  return { server, started }
}

const folders = (args) =>
  [...args[1].matchAll(/"([^"]*)"=\{trust_level="untrusted"\}/gu)].map(([, dir]) => dir)

test('App Server starts with the folders marked, as one table', () => {
  assert.deepEqual(nuphosTrustArgs(['/a.b/c d', '/']), [
    '-c',
    'projects={"/a.b/c d"={trust_level="untrusted"},"/"={trust_level="untrusted"}}',
  ])
  const { started } = adapter(['/work', '/'])

  assert.deepEqual(folders(started[0].args), ['/work', '/'])
})

test('a folder name is written as plain characters in its key and on a command line', () => {
  const name = 'C:\\a"={}}, %PATH% & \u00e9\u{1f600}\u007f\n'
  const [, table] = nuphosTrustArgs([name])
  const [, key] = table.match(/^projects=\{"([\w ./\\-]*)"=\{trust_level="untrusted"\}\}$/u)

  assert.equal(
    key.replaceAll(/\\U([\da-f]{8})/gu, (_, hex) => String.fromCodePoint(parseInt(hex, 16))),
    name,
  )
  assert.equal(
    nuphosAppServerLine('C:\\Program Files\\codex.cmd', nuphosTrustArgs(['C:\\x'])),
    '"C:\\Program Files\\codex.cmd" app-server -c "projects={\\"C\\U0000003a\\U0000005cx\\"={trust_level=\\"untrusted\\"}}"',
  )
})

test('a covered folder keeps the process, before and after a thread is open', async () => {
  const { server, started } = adapter(['/work', '/'])

  await server.connection.nuphosCover(['/work'])
  await server.connection.sendRequest('thread/start', {})
  await server.connection.nuphosCover(['/', '/work'])
  assert.equal(started.length, 1)
})

test('another folder before the first thread starts App Server again with all of them', async () => {
  const { server, started } = adapter(['/work', '/'])
  const { connection } = server
  const seen = []

  server.onStderr((data) => seen.push(data))
  connection.onRequest('ask', () => 'asked')
  connection.onUnhandledNotification(() => 'told')
  connection.onNotification('gone', () => {}).dispose()
  await connection.sendRequest('initialize', { clientInfo: 1 })
  await connection.sendRequest('account/read', {})
  await connection.sendRequest('skills/extraRoots/set', { extraRoots: ['/old'] })
  await connection.sendRequest('skills/extraRoots/set', { extraRoots: ['/extra'] })
  await connection.nuphosCover(['/other', '/'])

  const [first, second] = started

  assert.equal(started.length, 2)
  assert.deepEqual(folders(second.args), ['/work', '/', '/other'])
  assert.ok(first.ended && first.killed)
  assert.equal(server.process, second.process)
  assert.deepEqual(second.sent, [
    ['initialize', { clientInfo: 1 }],
    ['skills/extraRoots/set', { extraRoots: ['/extra'] }],
  ])
  assert.deepEqual(Object.keys(second.handlers), ['ask', '*'])
  second.process.stderr.emit('data', 'late')
  assert.deepEqual(seen, ['late'])
  assert.equal(await connection.sendRequest('thread/start', {}), second)
})

test('another folder is refused once a thread was started, resumed or forked', async () => {
  for (const method of ['thread/start', 'thread/resume', 'thread/fork']) {
    const { server, started } = adapter(['/work'])

    await server.connection.sendRequest(method, {})
    await assert.rejects(server.connection.nuphosCover(['/work', '/other']), /another folder/u)
    await assert.rejects(server.connection.nuphosCover(['/other']), /another folder/u)
    assert.equal(started.length, 1)
  }
})
