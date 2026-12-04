// Whether an agent on this computer is in a turn, asked of its openab rather than read off the
// tunnel's traffic: a turn outlives the stream that started it (#5543).

import type { LocalAgentProvider } from './agent-cli.ts'
import type { SocketLike, TunnelClientDeps } from './tunnel-streams.ts'

/** Every agent running here, the added ones too, asked at once. */
export async function agentsInTurn(
  deps: Pick<TunnelClientDeps, 'status' | 'connectRuntime'>,
): Promise<boolean> {
  const { agents, instances = [] } = deps.status()
  const runtimes: { provider: LocalAgentProvider; instanceId?: string }[] = [
    ...Object.keys(agents).map((provider) => ({ provider: provider as LocalAgentProvider })),
    ...instances,
  ]
  const answers = await Promise.all(
    runtimes.map(({ provider, instanceId }) => {
      const socket = deps.connectRuntime('control', provider, instanceId)

      return socket ? askInTurn(socket) : Promise.resolve(false)
    }),
  )

  return answers.some(Boolean)
}

/**
 * One openab's answer over a control connection (`_openab/runtime/state`). An agent that cannot
 * answer counts as idle, as the backend's Box update does: waiting on it could block for good.
 */
export function askInTurn(socket: SocketLike, timeoutMs = 3_000): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (busy: boolean) => {
      resolve(busy)
      clearTimeout(timer)
      socket.close()
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    const call = (id: number, method: string, params: object) =>
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))

    socket.addEventListener('open', () => call(1, 'initialize', { protocolVersion: 1 }))
    socket.addEventListener('message', ({ data }) => {
      let reply: { id?: unknown; result?: { sessions?: { state?: unknown }[] }; error?: unknown }

      try {
        reply = JSON.parse(String(data)) as typeof reply
      } catch {
        return
      }
      if (reply.error) done(false)
      else if (reply.id === 1) call(2, '_openab/runtime/state', {})
      else if (reply.id === 2) {
        const sessions = reply.result?.sessions

        done(Array.isArray(sessions) && sessions.some((session) => session.state === 'active'))
      }
    })
    socket.addEventListener('close', () => done(false))
    socket.addEventListener('error', () => done(false))
  })
}
