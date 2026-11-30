// This computer's own screen on Windows, end to end on a real Windows desktop (#5321): a viewer
// (windows-screen-viewer.ts) watches the screen the app serves from its own process, and what it
// sends back has to land on the computer itself — the cursor where it was sent, the text in a
// window that was never told about this stream. Runs under Electron, because the screen's pixels
// are Electron's desktopCapturer.
// Usage: electron windows-screen-e2e.js <bundle dir> <out dir>
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { app } from 'electron'

import { localToolStreams } from '../electron/main/local-runtime/cua-stream.ts'
import { WindowsScreen } from '../electron/main/local-runtime/windows-screen.ts'

import { Viewer } from './windows-screen-viewer.ts'

const [bundle, out] = process.argv.slice(2)

if (!bundle || !out) throw new Error('usage: windows-screen-e2e.js <bundle dir> <out dir>')
mkdirSync(out, { recursive: true })

/** What the driver takes to act on an event the screen passed it on. */
const ACTED_MS = 2_000
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Result = {
  isError?: boolean
  content: { type: string; text?: string }[]
  structuredContent?: Record<string, unknown>
}

let turn = 0

/** One driver call, the way the device tunnel makes one: the verification, not the screen itself. */
async function call(tool: string, args: Record<string, unknown> = {}): Promise<Result> {
  const stream = localToolStreams(bundle, undefined, 'win32').connectCua?.()

  if (!stream) throw new Error('Computer Use is not served on win32')
  const answered = new Promise<Result>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${tool} did not answer in 120s`)), 120_000)

    stream.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as { t: string; result?: Result }

      if (message.t !== 'result' || !message.result) return
      clearTimeout(timer)
      resolve(message.result)
    })
  })

  await new Promise((resolve) => setImmediate(resolve))
  stream.send(
    JSON.stringify({
      t: 'call',
      session: 'screen-e2e',
      turn: String(++turn),
      tool,
      arguments: args,
    }),
  )
  const result = await answered
  const text = result.content.map((part) => part.text ?? `[${part.type}]`).join('\n')

  console.log(`\n### ${tool} ${result.isError ? 'FAILED' : 'ok'}\n${text.slice(0, 600)}`)

  return result
}

const numberIn = (result: Result, key: string): number => {
  const value = result.structuredContent?.[key]

  return typeof value === 'number' ? value : Number.NaN
}

const save = (name: string, png: Buffer) => {
  const file = path.join(out, name)

  writeFileSync(file, png)
  console.log(`picture -> ${file} (${String(Math.round(png.length / 1024))} KiB)`)
}

const checks: string[] = []
const check = (what: string, passed: boolean) => {
  checks.push(`${passed ? 'ok  ' : 'FAIL'} ${what}`)
  if (!passed) process.exitCode = 1
}

/** A window to look at and reach into, which knows nothing about the screen's stream. */
async function notepad(): Promise<{ pid: number; windowId: number }> {
  const opened = await call('launch_app', { path: 'C:\\Windows\\System32\\notepad.exe' })
  const pid = numberIn(opened, 'pid')
  const listed = await call('list_windows', { pid })
  const windows = listed.structuredContent?.windows
  const window = Array.isArray(windows) ? (windows[0] as Record<string, unknown>) : undefined
  const windowId = typeof window?.window_id === 'number' ? window.window_id : Number.NaN

  if (Number.isNaN(pid) || Number.isNaN(windowId)) throw new Error('Notepad opened no window')

  return { pid, windowId }
}

/**
 * Notepad in front, and the middle of it in this computer's own pixels. Every driver call this run
 * makes starts a console process of its own, which takes the foreground back, so the window is
 * raised again right before the viewer aims at it — and nothing else is called until it has.
 */
async function raise(window: { pid: number; windowId: number }): Promise<[number, number]> {
  await call('bring_to_front', { pid: window.pid, window_id: window.windowId })
  const state = await call('get_window_state', { pid: window.pid, window_id: window.windowId })
  const bounds = (state.structuredContent?.window_bounds ?? {}) as Partial<
    Record<'x' | 'y' | 'width' | 'height', number>
  >

  return [(bounds.x ?? 0) + (bounds.width ?? 400) / 2, (bounds.y ?? 0) + (bounds.height ?? 300) / 2]
}

async function main(): Promise<void> {
  await app.whenReady()
  const size = await call('get_screen_size')
  const window = await notepad()
  const viewer = new Viewer(new WindowsScreen(path.join(bundle, 'cua-driver.exe')))

  await viewer.open()
  console.log(`\nthe screen is ${String(viewer.width)}x${String(viewer.height)}`)
  check('the screen names itself this computer', viewer.name === 'This computer')
  check('the screen fits a viewer', viewer.width > 0 && viewer.width <= 1280)
  const first = await viewer.frame()

  save('01-screen.png', first)
  check('the first frame is a picture of this computer', viewer.colours() > 4)

  // Viewer coordinates are the capture's, which the screen scales back to Windows' own pixels.
  const scale = numberIn(size, 'width') / viewer.width
  const middle = await raise(window)
  const x = Math.round(middle[0] / scale)
  const y = Math.round(middle[1] / scale)

  viewer.pointer(0, x, y)
  await wait(ACTED_MS)
  const cursor = await call('get_cursor_position')
  const away = Math.max(
    Math.abs(numberIn(cursor, 'x') - Math.round(x * scale)),
    Math.abs(numberIn(cursor, 'y') - Math.round(y * scale)),
  )

  check(`the pointer went where the viewer sent it (${String(away)} px away)`, away <= 2)
  // Notepad in front with nothing called after it, then a click to put the caret in its text and
  // text with a correction, as a person types them.
  await raise(window)
  viewer.pointer(1, x, y)
  viewer.pointer(0, x, y)
  await wait(ACTED_MS)
  viewer.type('nuphos')
  viewer.key(0xff08)
  await wait(ACTED_MS * 2)
  // The picture is taken before anything is asked of the driver again, so it holds the window as
  // the viewer left it rather than whatever a console process raised next.
  const after = await viewer.frame()

  save('02-typed.png', after)
  // The keys landing is one thing; the viewer seeing what they did is the other half of a screen.
  check('what the viewer sees moved on after it typed', !after.equals(first))
  const typed = await call('get_window_state', { pid: window.pid, window_id: window.windowId })
  const text = JSON.stringify(typed.structuredContent ?? typed.content)

  console.log(`\nwhat the window holds now: ${text.slice(0, 2_000)}`)
  // Notepad keeps its text to itself, but its status bar says where the caret is: six letters typed
  // and one taken back leave it after five, at column 6.
  check('the keys reached the window, backspace and all', text.includes('Ln 1, Col 6'))
  await call('kill_app', { pid: window.pid })
}

// No top-level await: this is the main of an Electron that has no module of its own.
void main()
  .catch((error: unknown) => check(`the run finished (${String(error)})`, false))
  .finally(() => {
    console.log(`\n${checks.join('\n')}`)
    app.exit(process.exitCode === 1 ? 1 : 0)
  })
