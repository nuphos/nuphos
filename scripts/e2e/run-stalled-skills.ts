// Temporary evidence only: a real Bot turn while skill storage accepts requests and never answers.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { client } from './binding-access-scenarios.ts'
import { bundle } from './evidence-bundle.ts'
import { artifacts, spawn, stopAll } from './processes.ts'
import { agentOnline, startSecondComputer } from './second-computer.ts'
import { startStack } from './stack.ts'
import { stall } from './stall-proxy.ts'

const PORT = '18999'
const WAIT = Number(process.env.STALL_SECONDS ?? 180) * 1000
const out = join(artifacts, 'model.jsonl')
const reached = (turn: string) =>
  (existsSync(out) ? readFileSync(out, 'utf8').trim().split('\n') : [])
    .filter(Boolean).map((l) => JSON.parse(l) as { at: number; turn: string; list: boolean })
    .find((r) => r.turn === turn)
const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`

async function main() {
  const stack = await startStack()
  const api = client(stack.apiUrl, stack.token)
  spawn('stub-model', ['node', resolve(import.meta.dirname, 'stub-model.mjs'), PORT, out], { env: { PATH: process.env.PATH ?? '' } })
  const computer = await startSecondComputer(stack, 'evidence', {
    prepare: (home) => {
      mkdirSync(join(home, '.local', 'bin'), { recursive: true })
      symlinkSync(process.env.REAL_CLAUDE!, join(home, '.local', 'bin', 'claude'))
      mkdirSync(join(home, '.claude'), { recursive: true })
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_AUTH_TOKEN: 'e2e' } }))
    },
  })
  await agentOnline(stack, stack.token, computer.deviceId)
  const listed = (await api('GET', `/teams/${stack.teamId}/agent-runtimes`)).body as { runtimes: { id: string; local?: { deviceId: string } }[] }
  const runtimeId = listed.runtimes.find((r) => r.local?.deviceId === computer.deviceId)!.id
  const target = `teamId=${stack.teamId}&runtimeId=${runtimeId}&agentRuntime=claude-code`
  const preview = (await (await fetch(`${stack.apiUrl}/agent/bot-imports/preview?${target}`, {
    method: 'POST', headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/zip' }, body: bundle,
  })).json()) as { id: string; items: { key: string; sessionId: string }[] }
  const applied = await api('POST', `/agent/bot-imports/${preview.id}/apply?${target}`, { botKeys: ['reports'], chatKeys: [], enableSchedules: false })
  console.log('EVIDENCE import', applied.status)
  const bot = preview.items.find((i) => i.key === 'reports')!.sessionId

  const say = async (turn: string) => {
    const from = Date.now()
    stall.held = 0
    stall.since = []
    let ended = ''
    const reply = fetch(`${stack.apiUrl}/agent/chat`, {
      method: 'POST', headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: bot, teamId: stack.teamId, messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text: `Hello. E2E_TURN:${turn}` }] }], streamId: randomUUID(), runtimeId, agentRuntime: 'claude-code' }),
    }).then(async (r) => {
      const body = await r.text()
      writeFileSync(join(artifacts, `stream-${turn}.txt`), body)
      ended = `HTTP ${String(r.status)}, reply shown: ${String(body.includes('Reply from the stand-in model.'))}, ended after ${s(Date.now() - from)}`
    }).catch((e) => { ended = `failed after ${s(Date.now() - from)}: ${String(e)}` })
    while (!ended && Date.now() - from < WAIT) await new Promise((r) => setTimeout(r, 100))
    const hit = reached(turn)
    console.log(`EVIDENCE ${turn}: storage ${stall.on ? 'never answers' : 'answers'}; model reached ${hit ? `after ${s(hit.at - from)}, skill list in the turn: ${String(hit.list)}` : `NOT within ${s(Date.now() - from)}`}; ${ended || 'turn STILL WAITING'}; storage requests held: ${String(stall.held)}`)
    const marks = existsSync(`${out}.refresh`) ? readFileSync(`${out}.refresh`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
    for (const m of marks.filter((x) => x.to >= from))
      console.log(`  REFRESH ${m.afterTurn ? 'after turn' : 'before prompt'}: from +${s(m.from - from)} to +${s(m.to - from)}; team ${s(m.team)} ok=${String(m.teamOk)}; personal ${s(m.personal)}`)
    for (const l of stall.since) console.log('  held:', l)
    return { reply, open: !ended }
  }
  await say('healthy')
  stall.on = true
  for (const n of [1, 2, 3, 4]) await say(`stalled_${String(n)}`)
  stall.on = false
  for (const n of [1, 2]) await say(`recovered_${String(n)}`)
  await computer.stop()
  await stopAll()
  process.exit(0)
}
main().catch(async (e) => { console.error(e); await stopAll(); process.exit(1) })
