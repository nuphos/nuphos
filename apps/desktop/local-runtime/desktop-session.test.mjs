import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  DISPLAY,
  HELD,
  MANUAL_IDLE_MS,
  START_LOCK_MS,
  computerUse,
  desktopRelay,
  exclusively,
  join,
  leave,
  listDesktops,
  readSession,
  reap,
  sessionFile,
  startXvnc,
  vncSocket,
  writeXauthority,
  xauthority,
  xdgDir,
  xvncArgs,
} from './desktop-session.mjs'

/**
 * `reap` without reaching this machine's real displays: a pgrep that reports another
 * desktop on :7, and a pkill that only records what it was asked to end.
 */
async function reapHere(pool, now) {
  const { PATH } = process.env
  const bin = mkdtempSync(path.join(os.tmpdir(), 'tools-'))
  const log = path.join(bin, 'killed')

  writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\necho "7 Xvnc :7 -rfbport 0"\n', {
    mode: 0o755,
  })
  writeFileSync(path.join(bin, 'pkill'), `#!/bin/sh\necho "$3" >> ${log}\n`, { mode: 0o755 })
  process.env.PATH = bin
  try {
    await reap(pool, now)
  } finally {
    process.env.PATH = PATH
  }

  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
}

test('a reap ends only displays its own pool started', async () => {
  const pool = mkdtempSync(path.join(os.tmpdir(), 'desktops-'))

  assert.deepEqual(await reapHere(pool), [])
  mkdirSync(xdgDir(pool, DISPLAY))
  assert.deepEqual(await reapHere(pool), [
    `^Xvnc :${String(DISPLAY)} `,
    `${xdgDir(pool, DISPLAY)}/bus`,
  ])
})

const gone = 2 ** 22 - 1

test('every session uses the one desktop, listed once per session', () => {
  const pool = mkdtempSync(path.join(os.tmpdir(), 'desktops-'))

  join(pool, 's1')
  join(pool, 's2')
  join(pool, 's1')
  assert.deepEqual(
    listDesktops(pool).map((d) => [d.display, d.sessionId]),
    [
      [DISPLAY, 's1'],
      [DISPLAY, 's2'],
    ],
  )
  // Leaving drops only the session's own record, and only for the pid that wrote it.
  leave(pool, 's1', process.ppid)
  assert.equal(readSession(pool, 's1')?.pid, process.pid)
  leave(pool, 's1')
  assert.deepEqual(
    listDesktops(pool).map((d) => d.sessionId),
    ['s2'],
  )
})

test('a session whose run died is not listed, and gets its record back under its new pid', async () => {
  const pool = mkdtempSync(path.join(os.tmpdir(), 'desktops-'))

  writeFileSync(sessionFile(pool, 'gone'), JSON.stringify({ sessionId: 'gone', pid: gone }))
  writeFileSync(sessionFile(pool, 's3'), JSON.stringify({ sessionId: 's3', pid: gone }))
  assert.deepEqual(listDesktops(pool), [])
  join(pool, 's3')
  assert.equal(readSession(pool, 's3')?.pid, process.pid)
  await reapHere(pool)
  assert.deepEqual(readdirSync(pool), [path.basename(sessionFile(pool, 's3'))])
})

test('a desktop opened by hand is adopted by the session and dropped when unwatched', async () => {
  const pool = mkdtempSync(path.join(os.tmpdir(), 'desktops-'))

  join(pool, 's1', process.pid, true)
  assert.equal(readSession(pool, 's1')?.manual, true)
  // The session's own server takes it over; it is no longer manual, and opening by hand leaves it so.
  join(pool, 's1', process.ppid)
  join(pool, 's1', process.pid, true)
  assert.equal(readSession(pool, 's1')?.pid, process.ppid)
  assert.equal(readSession(pool, 's1')?.manual, undefined)

  // One opened by hand that nobody watched for MANUAL_IDLE_MS goes; a watched one stays.
  join(pool, 's2', process.pid, true)
  join(pool, 's3', process.pid, true)
  const stale = (Date.now() - MANUAL_IDLE_MS - 1_000) / 1000

  utimesSync(sessionFile(pool, 's2'), stale, stale)
  await reapHere(pool)
  assert.deepEqual(
    listDesktops(pool).map((d) => d.sessionId),
    ['s1', 's3'],
  )
})

test('a display left from before one desktop per computer stays until its session ends', async () => {
  const pool = mkdtempSync(path.join(os.tmpdir(), 'desktops-'))
  const old = (display, pid) => {
    writeFileSync(
      path.join(pool, `${String(display)}.lock`),
      JSON.stringify({ sessionId: 'old', pid }),
    )
    mkdirSync(xdgDir(pool, display))
  }

  // Old sessions took their displays from :2 up; the shared one never lands on theirs.
  old(2, process.pid)
  old(3, process.pid)
  old(4, gone)
  join(pool, 's1')
  mkdirSync(xdgDir(pool, DISPLAY))
  assert.ok(DISPLAY > 2 + os.cpus().length)
  await reapHere(pool)
  assert.deepEqual(readdirSync(pool).sort(), [
    `${String(DISPLAY)}.xdg`,
    '2.lock',
    '2.xdg',
    '3.lock',
    '3.xdg',
    path.basename(sessionFile(pool, 's1')),
  ])
})

test('starts run one at a time, and a start that throws or died frees the lock', async () => {
  const pool = mkdtempSync(path.join(os.tmpdir(), 'desktops-'))
  const ran = []
  const slow = (name) => async () => {
    ran.push(`${name} in`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    ran.push(`${name} out`)
  }

  await Promise.all([exclusively(pool, slow('a')), exclusively(pool, slow('b'))])
  assert.deepEqual(ran, ['a in', 'a out', 'b in', 'b out'])
  await assert.rejects(
    exclusively(pool, () => Promise.reject(new Error('no Xvnc'))),
    /no Xvnc/u,
  )
  assert.equal(await exclusively(pool, () => 'next'), 'next')
  // A lock left by a start that died is taken over once it is older than any start takes.
  const lock = path.join(pool, 'start.lock')
  const old = (Date.now() - START_LOCK_MS - 1_000) / 1000

  writeFileSync(lock, '')
  utimesSync(lock, old, old)
  assert.equal(await exclusively(pool, () => 'after a crash'), 'after a crash')
  assert.equal(existsSync(lock), false)
})

test('a reap waits for a start, so the session that just joined keeps the desktop', async () => {
  const pool = mkdtempSync(path.join(os.tmpdir(), 'desktops-'))
  let reaped = false

  mkdirSync(xdgDir(pool, DISPLAY), { recursive: true })
  await Promise.all([
    exclusively(pool, async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.equal(reaped, false)
      join(pool, 's1')
    }),
    new Promise((resolve) => setTimeout(resolve, 50))
      .then(() => reapHere(pool))
      .then(() => {
        reaped = true
      }),
  ])
  assert.equal(existsSync(xdgDir(pool, DISPLAY)), true)
})

/** A stand-in computer-use server: answers the handshake and tool list, echoes calls with its display. */
function fakeServers() {
  const started = []
  const start = (env) => {
    let handle
    const server = {
      env,
      got: [],
      killed: false,
      send(message) {
        server.got.push(message)
        const display = env?.DISPLAY ?? 'none'

        if (message.method === 'initialize')
          handle({ id: message.id, result: { instructions: 'computer use' } })
        if (message.method === 'tools/list')
          handle({ id: message.id, result: { tools: [{ name: 'click' }] } })
        if (message.method === 'tools/call')
          handle({ id: message.id, result: { content: [{ type: 'text', text: display }] } })
      },
      onMessage(h) {
        handle = h
      },
      kill() {
        server.killed = true
      },
    }

    started.push(server)

    return server
  }

  return { started, start }
}

const handshake = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/list' },
]

test('the desktop waits for the first tool call; listing tools needs none', async () => {
  const { started, start } = fakeServers()
  const sent = []
  let claims = 0
  const relay = desktopRelay({
    send: (message) => sent.push(message),
    start,
    desktop: () => {
      claims++

      return Promise.resolve({ display: 3, env: { DISPLAY: ':3' } })
    },
  })

  for (const message of handshake) await relay.receive(message)
  assert.equal(claims, 0)
  assert.equal(relay.display, null)
  assert.deepEqual(
    sent[1].result.tools.map((tool) => tool.name),
    ['click'],
  )

  await relay.receive({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'click' } })
  await relay.receive({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'click' } })
  assert.equal(claims, 1)
  assert.equal(relay.display, 3)
  // The display-less server is replaced by one on the desktop, told the handshake again.
  assert.equal(started.length, 2)
  assert.equal(started[0].killed, true)
  assert.deepEqual(
    started[1].got.map((message) => message.method),
    ['initialize', 'notifications/initialized', 'tools/call', 'tools/call'],
  )
  // Its reply to the replayed handshake stays here; the calls' replies reach the agent.
  assert.deepEqual(
    sent.slice(2).map((message) => [message.id, message.result.content[0].text]),
    [
      [3, ':3'],
      [4, ':3'],
    ],
  )
})

test('a desktop that fails to start answers the call, and the next call tries again', async () => {
  const { start } = fakeServers()
  const sent = []
  let up = false
  const relay = desktopRelay({
    send: (message) => sent.push(message),
    start,
    desktop: () =>
      up
        ? Promise.resolve({ display: 2, env: { DISPLAY: ':2' } })
        : Promise.reject(new Error('Xvnc :2 did not start')),
  })

  await relay.receive({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'click' } })
  assert.equal(sent[0].result.isError, true)
  assert.match(sent[0].result.content[0].text, /did not start/u)
  up = true
  await relay.receive({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'click' } })
  assert.equal(sent[1].result.content[0].text, ':2')
})

// While a person holds the desktop (Take over), the agent's input waits for them;
// it may still look. The stream renews the hold, so a lapsed one frees it (#5321).
test('input waits while a person holds the desktop, looking does not', async () => {
  const { started, start } = fakeServers()
  const xdg = mkdtempSync(path.join(os.tmpdir(), 'desktop-xdg-'))
  const sent = []
  const relay = desktopRelay({
    send: (message) => sent.push(message),
    start,
    desktop: () => Promise.resolve({ display: 3, env: { DISPLAY: ':3', XDG_RUNTIME_DIR: xdg } }),
  })
  const call = (id, name) =>
    relay.receive({ jsonrpc: '2.0', id, method: 'tools/call', params: { name } })
  const hold = (since) =>
    writeFileSync(path.join(xdg, 'instabox-control'), `human Sam ${String(since)}\n`)

  for (const message of handshake) await relay.receive(message)
  hold(Math.floor(Date.now() / 1000))
  await call(3, 'click')
  await call(4, 'type_text')
  await call(5, 'get_app_state')
  assert.deepEqual(
    sent.slice(2).map((message) => [message.id, message.result.isError ?? false]),
    [
      [3, true],
      [4, true],
      [5, false],
    ],
  )
  assert.equal(sent[2].result.content[0].text, HELD)
  assert.deepEqual(
    started
      .at(-1)
      .got.filter((message) => message.method === 'tools/call')
      .map((message) => message.id),
    [5],
  )
  // A tool it does not know as looking waits too, and so does each call in a batch (#5328).
  await call(7, 'new_input_tool')
  await relay.receive([
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'click' } },
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'list_apps' } },
  ])
  assert.deepEqual(
    sent.slice(5).map((message) => [message.id, message.result.isError ?? false]),
    [
      [7, true],
      [8, true],
      [9, false],
    ],
  )
  // A hold the stream stopped renewing has lapsed.
  hold(Math.floor(Date.now() / 1000) - 31)
  await call(6, 'click')
  assert.equal(sent.at(-1).result.content[0].text, ':3')
})

// The agent's runtime ends a session by signalling its whole process group, which
// already reaches the computer-use server; a second signal from here re-entered its
// handler and left it hung for good, holding the session's home (#4727).
test(
  "ending the session closes the computer-use server's stdin instead of signalling it",
  {
    skip: process.platform === 'win32',
  },
  async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'desktop-session-'))
    const log = path.join(dir, 'proxy.log')

    // Stands in for `open-computer-use mcp`: notes each signal, then EOF on stdin.
    writeFileSync(
      path.join(dir, 'open-computer-use'),
      `#!/bin/sh\ntrap 'echo signal >> "${log}"' TERM HUP INT\necho started >> "${log}"\nwhile read -r line; do :; done\necho eof >> "${log}"\n`,
    )
    chmodSync(path.join(dir, 'open-computer-use'), 0o755)
    const session = spawn(
      process.execPath,
      [new URL('desktop-session.mjs', import.meta.url).pathname, 'serve'],
      {
        env: {
          PATH: `${dir}:/usr/bin:/bin`,
          HOME: dir,
          NUPHOS_SESSION_ID: 'session',
          NUPHOS_DESKTOP_POOL: path.join(dir, 'pool'),
        },
        stdio: ['pipe', 'ignore', 'inherit'],
      },
    )
    const until = async (done) => {
      for (const deadline = Date.now() + 5000; !done() && Date.now() < deadline;)
        await new Promise((resolve) => setTimeout(resolve, 20))
    }

    await until(() => existsSync(log))
    session.kill('SIGTERM')
    await new Promise((resolve) => session.once('exit', resolve))
    await until(() => readFileSync(log, 'utf8').includes('eof'))
    assert.equal(readFileSync(log, 'utf8'), 'started\neof\n')
  },
)

// A Box wraps the server in its proxy, which also logs each call for the Box
// dashboard's activity panel; any other Linux computer runs it from PATH (#5328).
test(
  "a Box's proxy runs the server when present, otherwise the server runs from PATH",
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'desktop-session-'))
    const log = path.join(dir, 'ran.log')
    const proxy = path.join(dir, 'proxy')

    writeFileSync(
      proxy,
      `import sys\nopen(${JSON.stringify(log)}, 'a').write(' '.join(['proxy', *sys.argv[1:]]) + '\\n')\n`,
    )
    writeFileSync(path.join(dir, 'open-computer-use'), `#!/bin/sh\necho "server $*" >> "${log}"\n`)
    chmodSync(path.join(dir, 'open-computer-use'), 0o755)
    const run = async (proxyPath) => {
      const { child } = computerUse({ PATH: `${dir}:/usr/bin:/bin` }, proxyPath)

      child.stdin.end()
      await new Promise((resolve) => child.once('exit', resolve))
    }

    await run(proxy)
    await run(path.join(dir, 'no-proxy'))
    assert.equal(readFileSync(log, 'utf8'), 'proxy -- open-computer-use mcp\nserver mcp\n')
  },
)

/** What a client reading from `target` gets first: the server's bytes, or the error that refused it. */
const firstRead = (target, hello = '') =>
  new Promise((resolve) => {
    const socket = connect(...target)

    socket.write(hello)
    socket.once('data', (chunk) => {
      resolve(chunk)
      socket.destroy()
    })
    socket.once('error', (error) => resolve(error.code))
  })

/** An X11 connection setup carrying `cookie`, or none: the server answers 1 to accept, 0 to refuse. */
function xHello(cookie) {
  const name = cookie ? Buffer.from('MIT-MAGIC-COOKIE-1\0\0') : Buffer.alloc(0)
  const head = Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0])

  head.writeUInt16LE(cookie ? 18 : 0, 6)
  head.writeUInt16LE(cookie ? cookie.length : 0, 8)

  return Buffer.concat([head, name, cookie ?? Buffer.alloc(0)])
}

// Another session runs as the same user, but no other user or container on the
// machine should reach a desktop: X takes only the display's cookie and RFB is
// served only on the display's 0600 socket. Needs a real Xvnc, so it runs on a
// Linux Box image, not on CI.
test(
  'a display takes X clients only with its cookie and serves RFB only on its own 0600 socket',
  { skip: spawnSync('Xvnc', ['-version']).error ? 'needs Xvnc' : false },
  async () => {
    const pool = mkdtempSync(path.join(os.tmpdir(), 'pool-'))
    const display = 90 + Math.floor(Math.random() * 9)
    const x = [`/tmp/.X11-unix/X${String(display)}`]

    mkdirSync(xdgDir(pool, display), { mode: 0o700 })
    writeXauthority(xauthority(pool, display))
    const xvnc = spawn('Xvnc', xvncArgs(pool, display), { stdio: 'ignore' })

    try {
      for (let i = 0; i < 50 && !existsSync(vncSocket(pool, display)); i++)
        await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(statSync(vncSocket(pool, display)).mode & 0o777, 0o600)
      assert.equal(statSync(xauthority(pool, display)).mode & 0o777, 0o600)
      assert.match(String(await firstRead([vncSocket(pool, display)])), /^RFB 003\.008/u)
      assert.equal(await firstRead([5900 + display, '127.0.0.1']), 'ECONNREFUSED')
      assert.equal(await firstRead([5900 + display, '::1']), 'ECONNREFUSED')
      const cookie = readFileSync(xauthority(pool, display)).subarray(-16)

      assert.equal((await firstRead(x, xHello()))[0], 0)
      assert.equal((await firstRead(x, xHello(Buffer.alloc(16))))[0], 0)
      assert.equal((await firstRead(x, xHello(cookie)))[0], 1)
    } finally {
      xvnc.kill()
    }
  },
)

// A display an older runtime started listens on a TCP port with no cookie. The next
// start replaces it, so it ends up on its own socket like a fresh one.
test(
  'a display started without its own RFB socket is replaced by one with it',
  { skip: spawnSync('Xvnc', ['-version']).error ? 'needs Xvnc' : false },
  async () => {
    const pool = mkdtempSync(path.join(os.tmpdir(), 'pool-'))
    const display = 80 + Math.floor(Math.random() * 9)
    const old = spawn(
      'Xvnc',
      [
        `:${String(display)}`,
        '-rfbport',
        String(5900 + display),
        '-localhost',
        '-SecurityTypes',
        'None',
      ],
      { stdio: 'ignore' },
    )

    try {
      for (let i = 0; i < 50 && !existsSync(`/tmp/.X11-unix/X${String(display)}`); i++)
        await new Promise((resolve) => setTimeout(resolve, 100))
      assert.match(String(await firstRead([5900 + display, '127.0.0.1'])), /^RFB/u)
      mkdirSync(xdgDir(pool, display), { mode: 0o700 })
      assert.equal(await startXvnc(pool, display, process.env), true)
      assert.match(String(await firstRead([vncSocket(pool, display)])), /^RFB 003\.008/u)
      assert.equal(await firstRead([5900 + display, '127.0.0.1']), 'ECONNREFUSED')
      assert.equal(await startXvnc(pool, display, process.env), false)
    } finally {
      old.kill()
      spawnSync('pkill', ['-TERM', '-f', `^Xvnc :${String(display)} `])
    }
  },
)

// #5547: two conversations using the desktop, and a `computer` card raised from a third,
// all show one desktop. Runs the real wrapper, Xvnc and XFCE, so only where they are
// installed, not on CI.
test(
  'two conversations and a card opened for a third all get the one desktop',
  {
    skip: ['Xvnc', 'xfce4-session'].some((command) => spawnSync('which', [command]).status !== 0)
      ? 'needs Xvnc and XFCE'
      : false,
    timeout: 120_000,
  },
  async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'desktop-e2e-'))
    const pool = path.join(dir, 'pool')
    const wrapper = new URL('desktop-session.mjs', import.meta.url).pathname
    const list = () =>
      JSON.parse(spawnSync(process.execPath, [wrapper, 'list', pool], { encoding: 'utf8' }).stdout)
        .map(({ sessionId, display }) => [sessionId, display])
        .sort()
    const sessions = []

    // Stands in for `open-computer-use mcp`; the desktop under it is real.
    writeFileSync(
      path.join(dir, 'open-computer-use'),
      '#!/bin/sh\nwhile read -r line; do :; done\n',
    )
    chmodSync(path.join(dir, 'open-computer-use'), 0o755)
    try {
      for (const sessionId of ['a', 'b']) {
        const session = spawn(process.execPath, [wrapper, 'serve'], {
          env: {
            ...process.env,
            PATH: `${dir}:${String(process.env.PATH)}`,
            HOME: path.join(dir, sessionId),
            NUPHOS_SESSION_ID: sessionId,
            NUPHOS_DESKTOP_POOL: pool,
          },
          stdio: ['pipe', 'ignore', 'inherit'],
        })

        sessions.push(session)
        session.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_apps' } })}\n`,
        )
        for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
          if (list().some(([id]) => id === sessionId)) break
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
      }
      const card = spawnSync(
        process.execPath,
        [wrapper, 'open', pool, 'card', String(process.pid)],
        {
          encoding: 'utf8',
        },
      )
      const display = Number(card.stdout)

      assert.deepEqual(list(), [
        ['a', display],
        ['b', display],
        ['card', display],
      ])
    } finally {
      const displays = list()

      for (const session of sessions) session.stdin.end()
      for (const [, display] of displays)
        spawnSync('pkill', ['-TERM', '-f', `^Xvnc :${String(display)} `])
      spawnSync('pkill', ['-TERM', '-f', `--address=unix:path=${pool}/`])
    }
  },
)
