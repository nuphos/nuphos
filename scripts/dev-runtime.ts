// The runtime row: the compose runtime container, which joins a team as a
// computer once `bun run dev:join` hands it a token.
import { markDirty, pushEvent } from './dev-event-log.ts'
import { runtime } from './dev-services.ts'
import { isQuitting } from './dev-shutdown.ts'
import { resetRow, startRuntimeContainer } from './dev-stack.ts'

const JOIN_HINT = 'bun run dev:join <token>'

let runtimeAttempt = 0

export async function startLocalRuntime() {
  const attempt = ++runtimeAttempt

  resetRow(runtime, 'joins as a computer')
  if (!(await startRuntimeContainer()) || isQuitting() || attempt !== runtimeAttempt) return
  runtime.status = 'ready'
  runtime.readyMs = runtime.startedAt ? Date.now() - runtime.startedAt : null
  runtime.health = { join: `Settings › Computers › Add computer, then ${JOIN_HINT}` }
  pushEvent(
    runtime,
    `ready — to join a team, create a join token in Settings › Computers, then run ${JOIN_HINT}`,
  )
  markDirty()
}
