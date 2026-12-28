// A model a conversation queued for its next turn that the agent then turns down is dropped:
// that turn and the next run on the last confirmed model instead of failing. On a real backend
// and OpenAB runtime, as the refusal is OpenAB's answer to the agent's.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { agentLog } from './agent-log.ts'
import { backendLog } from './backend-log.ts'
import { artifacts, logPath, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

let failed = false
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`)
  if (!ok) failed = true
}

try {
  console.log(`Artifacts: ${artifacts}`)
  mkdirSync(artifacts, { recursive: true })
  const stack = await startStack()
  const id = randomUUID()
  // How many lines of the backend log carry `event`, as run-end-trace-scenario.ts reads it.
  const logged = (event: string) =>
    backendLog().filter((line) => line.includes(`"event":"${event}"`)).length
  let sent = 0

  const turn = async (marker: string, text: string) => {
    // A turn sent while the last run is still winding down is queued behind it and never
    // reaches the agent, so wait for every earlier run to finish first.
    await until(
      'the earlier turns to finish',
      async () => logged('agent.chat.run.finished') >= sent,
    )
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    sent += 1
    const reply = await fetch(`${stack.apiUrl}/agent/chat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        id,
        teamId: stack.teamId,
        messages: [{ id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] }],
      }),
      signal: AbortSignal.timeout(120_000),
    })
    const body = await reply.text()
    const result = {
      status: reply.status,
      answered: body.includes(`ACK ${marker}`),
      rejected: body.includes('runtime_config_rejected'),
    }

    const queuedSoFar = logged('agent.chat.queued')

    console.log(`Turn ${marker}: ${JSON.stringify({ ...result, queuedSoFar })}`)

    return result
  }
  const refusals = () => agentLog(stack).filter((entry) => entry.event === 'setting-refused')

  // The conversation asks for a smaller model of its own; it applies from the next turn.
  const picked = await turn(
    'E2E_DELIVERY:pick',
    `Use a smaller model E2E_SELF_PICK:${id}:fixture-small E2E_DELIVERY:pick`,
  )

  check(picked.answered, 'the turn that queues the pick runs')
  await until('the pick to be queued', async () =>
    agentLog(stack).some((entry) => entry.event === 'self-picked'),
  )
  console.log(
    'Queued:',
    JSON.stringify(agentLog(stack).find((entry) => entry.event === 'self-picked')),
  )

  // The agent now turns every settings change down.
  writeFileSync(join(dirname(stack.acpLog), 'refuse-settings'), '')
  const next = await turn('E2E_DELIVERY:next', 'Carry on E2E_DELIVERY:next')
  const after = refusals().length
  const later = await turn('E2E_DELIVERY:later', 'And then E2E_DELIVERY:later')
  const dropped = readFileSync(logPath('backend'), 'utf8').includes(
    'agent.session.pending_config_rejected',
  )

  console.log(`Refusals: after next=${String(after)} after later=${String(refusals().length)}`)
  console.log(`Backend logged pending_config_rejected: ${String(dropped)}`)
  check(after === 1, 'the agent was asked for the queued pick before the next turn')
  check(next.answered && !next.rejected, 'the next turn runs on the confirmed model')
  check(later.answered && !later.rejected, 'the turn after it runs too')
  check(refusals().length === 1, 'the refused pick is not asked for again')
  check(dropped, 'the backend logs the dropped pick')
} catch (error) {
  console.error(error)
  failed = true
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
