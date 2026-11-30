// Scratch (#5269): drives a few Computer Use calls on a real Windows desktop and saves what it
// sees, so a PR comment can show the feature working rather than describe it.
// Usage: node windows-cua-shots.ts <bundle dir> <plan.json> <output dir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { localToolStreams } from '../electron/main/local-runtime/cua-stream.ts'

type Part = { type: string; text?: string; data?: string }
type Result = { isError?: boolean; content: Part[] }
type Step = { tool: string; arguments?: Record<string, unknown>; window?: string; as?: string; token?: number; named?: string }

/** `- explorer.exe (pid 1768) "Program Manager" [window_id: 65712]`, as list_windows prints it. */
const WINDOW = /^- (\S+) \(pid (\d+)\).*\[window_id: (\d+)\]/gm
let windows: { app: string; pid: number; id: number }[] = []
/** `✅ Launched notepad (pid 8380) in background.`, with its windows listed below it. */
const LAUNCHED = /Launched (\S+) \(pid (\d+)\)/
/** `  - [11] Button "Close" [actions=[invoke]]`, a row of a window read. */
const ROW = /^\s*- \[(\d+)\] \S+ "([^"]*)"/gm
let rows = new Map<string, number>()
/** `snapshot_id=s00000001`, which a row's element_token is built from. */
const SNAPSHOT = /snapshot_id=(\S+)/
let snapshot = ''

const [bundle, plan, outDir] = process.argv.slice(2)
const streams = localToolStreams(bundle, undefined, 'win32')
let turn = 0

function call(step: Step): Promise<Result> {
  const stream = streams.connectCua?.()

  if (!stream) throw new Error('Computer Use is not served on win32')

  return new Promise<Result>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${step.tool} did not answer in 120s`)), 120_000)

    stream.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as { t: string; id?: string; result?: Result }

      if (message.t === 'elicit' && message.id)
        stream.send(JSON.stringify({ t: 'elicit-reply', id: message.id, accept: true }))
      if (message.t !== 'result' || !message.result) return
      clearTimeout(timer)
      resolve(message.result)
    })
    setImmediate(() =>
      stream.send(
        JSON.stringify({
          t: 'call',
          session: 'windows-shots',
          turn: String(++turn),
          tool: step.tool,
          arguments: step.arguments ?? {},
        }),
      ),
    )
  })
}

mkdirSync(outDir, { recursive: true })
let shot = 0

for (const step of JSON.parse(readFileSync(plan, 'utf8')) as Step[]) {
  if (step.window) {
    const target = windows.find((window) => window.app === step.window)

    if (!target) {
      console.log(`!! no window of ${step.window} is open`)
      continue
    }
    step.arguments = { ...step.arguments, pid: target.pid, window_id: target.id }
  }
  if (step.named) {
    const row = rows.get(step.named)

    if (row === undefined) {
      console.log(`!! this window has no ${step.named}`)
      continue
    }
    step.token = row
  }
  if (step.token !== undefined) step.arguments = { ...step.arguments, element_token: `${snapshot}:${String(step.token)}` }
  console.log(`\n=== ${step.tool} ${JSON.stringify(step.arguments ?? {})}`)
  let result: Result

  try {
    result = await call(step)
  } catch (error) {
    console.log(`!! ${error instanceof Error ? error.message : String(error)}`)
    continue
  }
  if (result.isError) console.log('!! the tool answered with an error')
  for (const part of result.content) {
    if (part.type === 'image' && part.data) {
      const file = path.join(outDir, `${String(++shot).padStart(2, '0')}-${step.as ?? step.tool}.png`)

      writeFileSync(file, Buffer.from(part.data, 'base64'))
      console.log(`[image ${String(part.data.length)} b64 chars] ${file}`)
    } else {
      const text = part.text ?? `[${part.type}]`

      if (SNAPSHOT.test(text)) {
        snapshot = SNAPSHOT.exec(text)?.[1] ?? snapshot
        rows = new Map([...text.matchAll(ROW)].map(([, row, name]) => [name, Number(row)]))
      }
      if (step.tool === 'list_windows')
        windows = [...text.matchAll(WINDOW)].map(([, app, pid, id]) => ({
          app,
          pid: Number(pid),
          id: Number(id),
        }))
      // The window a launch opens is in its own answer; asking again races the app's startup.
      const launched = LAUNCHED.exec(text)
      const opened = /\[window_id: (\d+)\]/.exec(text)

      if (launched && opened)
        windows = [
          { app: `${launched[1]}.exe`, pid: Number(launched[2]), id: Number(opened[1]) },
          ...windows,
        ]
      console.log(text)
    }
  }
}
process.exit(0)
