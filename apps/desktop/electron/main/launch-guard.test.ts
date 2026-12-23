import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Each launch runs in its own process, as Electron would: the guard acts while the first
// module loads and may end the process, which a test in this process could not survive.
type Launch = {
  packaged: boolean
  switches?: string[]
  env?: Record<string, string>
  debuggableBuild?: boolean
}

const appPaths = pathToFileURL(path.join(import.meta.dirname, 'app-paths.ts')).href

function launch({ packaged, switches = [], env = {}, debuggableBuild }: Launch) {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-guard-'))
  const script = `
    import { mock } from 'node:test'
    const appended = []
    const paths = {}
    mock.module('electron', { namedExports: { app: {
      isPackaged: ${packaged},
      commandLine: {
        hasSwitch: (name) => ${JSON.stringify(switches)}.includes(name),
        appendSwitch: (...args) => { appended.push(args) },
      },
      getName: () => 'k8s-gui',
      setName: () => {},
      setPath: (name, value) => { paths[name] = value },
      getPath: (name) => (name === 'appData' ? ${JSON.stringify(appData)} : paths[name] ?? ''),
    } } })
    ${debuggableBuild ? 'globalThis.__NUPHOS_DEBUGGABLE_BUILD__ = true' : ''}
    await import(${JSON.stringify(appPaths)})
    console.log('STARTED ' + JSON.stringify(appended))
  `
  const run = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--experimental-test-module-mocks',
      '--input-type=module',
      '-e',
      script,
    ],
    { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } },
  )

  fs.rmSync(appData, { recursive: true, force: true })
  const started = /^STARTED (.*)$/m.exec(run.stdout)?.[1]

  return {
    status: run.status,
    started: started !== undefined,
    appended: started ? (JSON.parse(started) as string[][]) : [],
    stderr: run.stderr,
  }
}

for (const name of ['remote-debugging-port', 'inspect']) {
  test(`a packaged app started with --${name} quits before starting`, () => {
    const run = launch({ packaged: true, switches: [name, 'no-sandbox'] })

    assert.equal(run.status, 1)
    assert.equal(run.started, false)
    assert.match(run.stderr, new RegExp(`--${name} is not accepted by a packaged build`))
  })
}

test('a packaged app starts with ordinary switches', () => {
  const run = launch({ packaged: true, switches: ['no-sandbox', 'hidden'] })

  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(run.appended, [])
})

test('a packaged app ignores ATLAS_DEV_CDP_PORT', () => {
  const run = launch({ packaged: true, env: { ATLAS_DEV_CDP_PORT: '9222' } })

  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(run.appended, [])
})

test('an unpacked app opens the ATLAS_DEV_CDP_PORT DevTools port', () => {
  const run = launch({ packaged: false, env: { ATLAS_DEV_CDP_PORT: '9222' } })

  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(run.appended, [['remote-debugging-port', '9222']])
})

test('the package built for the e2e suite keeps its DevTools switch', () => {
  const run = launch({ packaged: true, switches: ['remote-debugging-port'], debuggableBuild: true })

  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.started, true)
})
