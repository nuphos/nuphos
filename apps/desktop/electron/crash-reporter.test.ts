import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { before, beforeEach, mock, test } from 'node:test'

import type * as CrashReporter from './crash-reporter.ts'

type StartOptions = {
  submitURL: string
  uploadToServer: boolean
  compress: boolean
  rateLimit: boolean
  globalExtra: Record<string, string>
}

const noop = () => {}
// Reports go one at a time, so tests let each finish before the next change.
const settle = () => new Promise((resolve) => setImmediate(resolve))
const userData = mkdtempSync(path.join(tmpdir(), 'crash-reporter-'))
const settingFile = path.join(userData, 'diagnostics.json')
let uploads = false
let started: StartOptions | undefined
let launchSteps: string[] = []
let analytics: boolean[] = []
let broadcasts: unknown[][] = []
let exceptions: { error: unknown; properties?: Record<string, unknown> }[] = []
const syncHandlers = new Map<string, (event: { returnValue?: unknown }) => void>()
const CLOUD = 'https://api.nuphos.ai'
const SELF_HOSTED = 'https://api.example.test'
let setApiUrl: (url: string | null) => string
const extra = new Map<string, string>()
// What `ps` lists at launch.
let processes = ''

type CrashReporterModule = typeof CrashReporter
// A fresh module instance per "launch", so state read at startup is re-read.
let launches = 0
const launch = async (): Promise<CrashReporterModule> => {
  const mod = (await import(
    `./crash-reporter.ts?launch=${String(++launches)}`
  )) as CrashReporterModule

  mod.watchCrashes()

  return mod
}
const optIn = () => writeFileSync(settingFile, JSON.stringify({ send: true }))
const syncValue = (channel = 'diagnostics:enabled') => {
  const event: { returnValue?: unknown } = {}

  syncHandlers.get(channel)?.(event)

  return event.returnValue
}

before(async () => {
  delete process.env.VITE_DEV_SERVER_URL
  process.env.NUPHOS_CLI_CONFIG = path.join(userData, 'cli.test.yaml')
  process.env.NUPHOS_API_URL = SELF_HOSTED
  mock.module('electron', {
    namedExports: {
      app: { getPath: () => userData, getVersion: () => '9.8.7' },
      BrowserWindow: {
        getAllWindows: () => [
          { webContents: { send: (...args: unknown[]) => broadcasts.push(args) } },
        ],
      },
      ipcMain: {
        on: (channel: string, handler: (event: { returnValue?: unknown }) => void) => {
          syncHandlers.set(channel, handler)
        },
      },
      crashReporter: {
        start: (options: StartOptions) => {
          launchSteps.push('start')
          started = options
          uploads = options.uploadToServer
        },
        addExtraParameter: (key: string, value: string) => extra.set(key, value),
        setUploadToServer: (value: boolean) => {
          uploads = value
        },
      },
    },
  })
  mock.module('./analytics.ts', {
    namedExports: {
      captureMainException: (error: unknown, properties?: Record<string, unknown>) =>
        exceptions.push({ error, properties }),
      setMainAnalyticsEnabled: (on: boolean) => analytics.push(on),
    },
  })
  mock.module('node:child_process', {
    namedExports: { ...childProcess, execFileSync: () => processes },
  })
  mock.module('./main/device-identity.ts', {
    namedExports: { readDeviceIdentity: () => ({ deviceId: 'hardware-uuid-1234' }) },
  })
  ;({ setApiUrl } = await import('./api-endpoint.ts'))
})

beforeEach(() => {
  rmSync(settingFile, { force: true })
  setApiUrl(SELF_HOSTED)
  started = undefined
  launchSteps = []
  processes = ''
  analytics = []
  broadcasts = []
  exceptions = []
  extra.clear()
})

test('uploads plain minidumps to the backend with non-identifying annotations', async () => {
  optIn()
  await launch()

  assert.equal(started?.submitURL, `${SELF_HOSTED}/desktop/crash-reports`)
  assert.equal(started?.uploadToServer, true)
  assert.equal(started?.compress, false)
  assert.equal(started?.rateLimit, true)
  assert.equal(started?.globalExtra.arch, process.arch)
  // A hash, never the raw device id.
  assert.match(started?.globalExtra.device ?? '', /^[a-f0-9]{32}$/)
  assert.ok(!JSON.stringify(started).includes('hardware-uuid-1234'))
  for (const key of ['heap_used_mb', 'heap_limit_mb', 'uptime_s']) {
    assert.match(extra.get(key) ?? '', /^\d+$/, key)
  }
})

test('a self-hosted backend gets crash reports and never starts usage analytics', async () => {
  optIn()
  const { setSendDiagnostics } = await launch()

  assert.equal(started?.submitURL, `${SELF_HOSTED}/desktop/crash-reports`)
  assert.equal(started?.uploadToServer, true)
  assert.deepEqual(analytics, [false])
  assert.equal(syncValue(), true, 'the setting itself is on')
  assert.equal(syncValue('diagnostics:usage'), false)

  // Saving the setting as on does not start it either.
  assert.equal(setSendDiagnostics(true), true)
  assert.deepEqual(analytics, [false, false])
  assert.deepEqual(broadcasts, [['diagnostics:changed', false]])
})

test('moving to a self-hosted backend stops usage analytics and disables crash uploads until restart', async () => {
  setApiUrl(CLOUD)
  optIn()
  await launch()
  assert.equal(started?.submitURL, `${CLOUD}/desktop/crash-reports`)
  assert.equal(analytics.at(-1), true)
  assert.equal(syncValue('diagnostics:usage'), true)

  // Stop uploads before a later crash can use the previous destination.
  setApiUrl(SELF_HOSTED)
  assert.equal(analytics.at(-1), false)
  assert.equal(syncValue('diagnostics:usage'), false)
  assert.deepEqual(broadcasts.at(-1), ['diagnostics:changed', false])
  assert.equal(uploads, false)

  setApiUrl(CLOUD)
  assert.equal(analytics.at(-1), true)
  assert.deepEqual(broadcasts.at(-1), ['diagnostics:changed', true])
  assert.equal(uploads, false)
})

test('the setting defaults off: nothing is sent until the user turns it on', async () => {
  setApiUrl(CLOUD)
  const { setSendDiagnostics } = await launch()

  assert.equal(started?.uploadToServer, false)
  assert.equal(analytics.at(-1), false)
  assert.equal(syncValue(), false)
  assert.equal(syncValue('diagnostics:usage'), false)

  assert.equal(setSendDiagnostics(true), true)
  assert.equal(analytics.at(-1), true)
  assert.deepEqual(broadcasts.at(-1), ['diagnostics:changed', true])
  assert.equal(uploads, false, 'crash uploads start at the next launch')
  assert.deepEqual(JSON.parse(readFileSync(settingFile, 'utf8')), { send: true })
  assert.throws(() => setSendDiagnostics('no'))

  await launch()
  assert.equal(started?.uploadToServer, true)
})

test('turning the setting off stops analytics and crash uploads at once', async () => {
  setApiUrl(CLOUD)
  optIn()
  const { setSendDiagnostics } = await launch()

  assert.equal(uploads, true)
  assert.equal(analytics.at(-1), true)

  assert.equal(setSendDiagnostics(false), false)
  assert.equal(uploads, false)
  assert.equal(analytics.at(-1), false)
  assert.deepEqual(broadcasts.at(-1), ['diagnostics:changed', false])
  assert.equal(syncValue(), false)
  assert.equal(syncValue('diagnostics:usage'), false)
  assert.deepEqual(JSON.parse(readFileSync(settingFile, 'utf8')), { send: false })
  setSendDiagnostics(true)
  assert.equal(uploads, false, 'upload consent is restored only at the next launch')
})

test('an unreadable setting counts as off', async () => {
  writeFileSync(settingFile, '{')
  await launch()

  assert.equal(started?.uploadToServer, false)
  assert.equal(syncValue(), false)
})

test('a saved opt-out keeps uploads and analytics off from launch', async () => {
  writeFileSync(settingFile, JSON.stringify({ send: false }))
  await launch()

  assert.equal(started?.uploadToServer, false)
  assert.equal(analytics.at(-1), false)
  assert.equal(syncValue(), false)
})

test('a launch ends the Crashpad handlers a quit Nuphos left running before starting its own', async () => {
  const handler =
    '/Nuphos.app/Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler'

  processes = [
    `  501 ${handler} --database=${userData} --url=https://api.nuphos.ai/desktop/crash-reports --annotation=_version=0.132.0`,
    ` 1204 ${handler} --monitor-self --database=${userData}`,
    `  733 /Other.app/Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler --database=${userData}-other --url=x`,
    `  801 /usr/bin/vim --database=${userData} notes.txt`,
    '',
  ].join('\n')
  const kill = mock.method(process, 'kill', (pid: number) => {
    launchSteps.push(`kill ${String(pid)}`)

    return true
  })

  try {
    await launch()
  } finally {
    kill.mock.restore()
  }

  assert.deepEqual(launchSteps, ['kill 501', 'kill 1204', 'start'])
})

test('an unhandled rejection is reported with the app version', async () => {
  const existing = new Set(process.listeners('unhandledRejection'))
  const errorMock = mock.method(console, 'error', noop)

  await launch()

  const added = process.listeners('unhandledRejection').filter((l) => !existing.has(l))
  const reason = new Error('Cannot update while running on a read-only volume.')

  assert.equal(added.length, 1)
  added[0]?.(reason, Promise.resolve())
  errorMock.mock.restore()
  for (const listener of added) process.off('unhandledRejection', listener)

  assert.deepEqual(exceptions, [
    { error: reason, properties: { kind: 'unhandled_rejection', current_version: '9.8.7' } },
  ])
})

test('the backend learns an explicit usage data choice on sign-in and on every change', async (t) => {
  const { authSession } = await import('./auth-session.ts')
  const calls: { url: string; auth: string | undefined; body: unknown }[] = []

  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({
      url,
      auth: (init.headers as Record<string, string>).Authorization,
      body: JSON.parse(String(init.body)),
    })

    return new Response('{}')
  })
  const sent = () => {
    const unique = [...new Set(calls.map((call) => JSON.stringify(call)))]

    calls.length = 0

    return unique.map((call) => JSON.parse(call) as (typeof calls)[number])
  }
  const expected = (send: boolean) => [
    {
      url: `${SELF_HOSTED}/auth/usage-data`,
      auth: 'Bearer token-1',
      body: { deviceId: 'hardware-uuid-1234', send },
    },
  ]

  // Never touched: nothing is reported.
  const { setSendDiagnostics } = await launch()

  authSession.set('token-0', 'user-0')
  assert.deepEqual(sent(), [])
  authSession.set(null, null)

  // Turned off before this version: reported at the next sign-in, which includes each launch.
  writeFileSync(settingFile, JSON.stringify({ send: false }))
  authSession.set('token-1', 'user-1')
  await settle()
  assert.deepEqual(sent(), expected(false))

  setSendDiagnostics(true)
  await settle()
  assert.deepEqual(sent(), expected(true))
  setSendDiagnostics(false)
  await settle()
  assert.deepEqual(sent(), expected(false))

  authSession.set(null, null)
  assert.deepEqual(sent(), [])
})

test('a slow first report cannot overwrite a newer choice', async (t) => {
  const { authSession } = await import('./auth-session.ts')
  const { setSendDiagnostics } = await launch()
  let release = noop
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let requests = 0
  let applied: boolean | undefined

  authSession.set(null, null)
  rmSync(settingFile, { force: true })
  authSession.set('token-1', 'user-1')
  // Every earlier launch listens too; let theirs finish while there is no choice to send.
  await settle()
  // The backend keeps whichever choice it handles last; the first one is slow.
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests += 1
    if (requests === 1) await held
    applied = (JSON.parse(String(init.body)) as { send: boolean }).send

    return new Response('{}')
  })

  setSendDiagnostics(true)
  setSendDiagnostics(false)
  await settle()
  release()
  await settle()
  await settle()
  assert.equal(applied, false)
  authSession.set(null, null)
})

test('a report that could not be delivered is sent again', async (t) => {
  const { authSession } = await import('./auth-session.ts')
  const { setSendDiagnostics } = await launch()
  let requests = 0

  authSession.set(null, null)
  rmSync(settingFile, { force: true })
  authSession.set('token-1', 'user-1')
  // Every earlier launch listens too; let theirs finish while there is no choice to send.
  await settle()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(console, 'warn', noop)
  t.mock.method(globalThis, 'fetch', async () => {
    requests += 1
    if (requests === 1) throw new Error('offline')

    return new Response('{}')
  })

  setSendDiagnostics(false)
  await settle()
  assert.equal(requests, 1)
  t.mock.timers.tick(60_000)
  await settle()
  assert.equal(requests, 2)
  authSession.set(null, null)
})
