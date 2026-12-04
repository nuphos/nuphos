// A turn a deploy hands to the new backend is still running, so its agent can still change its
// owner's Instructions. Real backend, Redis, MongoDB and OpenAB; the fixture agent stands
// in for a model.
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { agentLog } from './agent-log.ts'
import { artifacts, logPath, stopAll, until } from './processes.ts'
import { startStack } from './stack.ts'

let failed = false

// As in the runtime image and on Desktop: text streams, so a resumed connection receives it.
process.env.OPENAB_ACP_STREAMING = 'true'

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack({ redis: true })
  const id = randomUUID()
  const marker = 'E2E_DELIVERY:instruction-handoff'
  const release = join(dirname(stack.acpLog), 'release')
  const written = () =>
    agentLog(stack).find((entry) => entry.event === 'instruction' && entry.marker === marker) as
      { result: { status: number; code?: string } } | undefined

  rmSync(release, { force: true })
  // The turn's stream stays open until it ends, so it is not awaited.
  void fetch(`${stack.apiUrl}/agent/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      id,
      teamId: stack.teamId,
      messages: [
        {
          id: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: `Work E2E_WAIT_RELEASE E2E_LATE_INSTRUCTION ${marker}` }],
        },
      ],
    }),
  })
    .then(async (response) => response.text())
    .catch(() => null)
  await until('the turn to start', async () =>
    agentLog(stack).some((entry) => entry.event === 'start' && entry.marker === marker),
  )
  // A new backend at the same address, as behind Nuphos Cloud's load balancer, takes the turn on.
  await stack.restartBackend()
  await until('the new backend to adopt the turn', async () =>
    readFileSync(logPath('backend'), 'utf8').includes('"agent.runtime_handoff.adopted"'),
  )
  // The agent writes the Instruction once released, in the turn the new replica carries.
  writeFileSync(release, '')
  await until('the agent to write the Instruction', async () => Boolean(written()))
  const write = written()!

  writeFileSync(join(artifacts, 'instruction-write.json'), JSON.stringify(write, null, 2))
  const ok = write.result.status === 201

  console.log(
    `${ok ? 'PASS' : 'FAIL'} the handed-on turn writes an Instruction: ${JSON.stringify(write.result)}`,
  )
  if (!ok) failed = true
} catch (error) {
  console.error(error)
  failed = true
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
