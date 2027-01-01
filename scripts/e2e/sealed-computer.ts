// A person's computer in an encrypted team: the Desktop app's own tunnel client and turn sealing, with a
// scripted agent in place of a CLI. The agent is behind the sealing, so it reads and writes plain words.
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { RuntimeTunnelClient } from '../../apps/desktop/electron/main/local-runtime/tunnel-client.ts'
import { sealedTeams } from '../../apps/desktop/electron/vault/sealed-teams.ts'
import { sealingTurns } from '../../apps/desktop/electron/vault/turns.ts'

import { until } from './processes.ts'

import type {
  SocketEvent,
  SocketLike,
} from '../../apps/desktop/electron/main/local-runtime/tunnel-client.ts'

type Json = Record<string, any>

/** A session with nothing running, ready for the next message. */
const IDLE = {
  schemaVersion: 2,
  state: 'idle',
  phase: 'idle',
  label: 'Ready',
  epoch: 'e2e',
  revision: 0,
  actions: { send: true, cancel: false, steer: false, reply: false },
  tools: [],
}

type Call = (method: string, path: string, body?: object) => Promise<Json>

/** An agent that answers every prompt with `reply`, noting the words it was asked. */
function scriptedAgent(asked: string[], reply: string): SocketLike {
  const listeners = new Map<string, ((event: SocketEvent) => void)[]>()
  const emit = (type: string, event: SocketEvent = {}) =>
    listeners.get(type)?.forEach((listener) => listener(event))
  const say = (message: Json) =>
    emit('message', { data: JSON.stringify({ jsonrpc: '2.0', ...message }) })
  let readyState = 0

  setTimeout(() => {
    readyState = 1
    emit('open')
  })

  function answer({ id, method, params }: Json): Json | undefined {
    const { sessionId } = params ?? {}

    if (method === 'initialize')
      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          _meta: { 'dev.openab/permissionRelay': true, 'dev.openab/sessionAuthority': 2 },
        },
        authMethods: [],
      }
    if (method === '_openab/session/state') return IDLE
    if (method === 'session/new') return { sessionId: randomUUID() }
    if (method !== 'session/prompt') return method.startsWith('session/') ? {} : undefined
    asked.push(...params.prompt.map((block: Json) => String(block.text ?? '')))
    say({ method: '_openab/session/prompt_accepted', params: { sessionId, requestId: id } })
    const content = { type: 'text', text: reply }

    say({
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content } },
    })

    return { stopReason: 'end_turn' }
  }

  return {
    get readyState() {
      return readyState
    },
    send(data) {
      const message = JSON.parse(String(data)) as Json

      if (message.id === undefined || !message.method) return
      const result = answer(message)

      say(
        result
          ? { id: message.id, result }
          : { id: message.id, error: { code: -32601, message: 'Not here' } },
      )
    },
    close() {
      if (readyState === 3) return
      readyState = 3
      emit('close')
    },
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])
    },
  }
}

/** Puts the computer online for whoever `token` signs in, holding `key` of the team key's `version`. */
export async function sealedComputer(
  { token, call }: { token: string; call: Call },
  {
    apiUrl,
    teamId,
    key,
    version,
  }: { apiUrl: string; teamId: string; key: Buffer; version: number },
  reply: string,
) {
  const deviceId = randomUUID()
  const asked: string[] = []
  const tunnel = `${apiUrl.replace(/^http/, 'ws')}/agent/devices/${deviceId}/runtime-tunnel`

  await call('PUT', '/agent/devices', {
    deviceId,
    label: 'Ada’s MacBook Pro',
    platform: 'darwin',
    allowLocalExec: true,
  })
  const keys = async () => new Map([[version, key]])
  const dir = mkdtempSync(path.join(tmpdir(), 'sealed-teams-'))
  const sealing = sealingTurns(sealedTeams(keys, dir, () => deviceId))
  const client = new RuntimeTunnelClient({
    connectBackend: () =>
      new WebSocket(tunnel, {
        headers: { authorization: `Bearer ${token}` },
      } as unknown as string[]) as unknown as SocketLike,
    connectRuntime: () => sealing(scriptedAgent(asked, reply)),
    status: () => ({ agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } } }),
  })

  client.start()
  await until('the computer’s runtime', async () =>
    ((await call('GET', `/teams/${teamId}/agent-runtimes`)).runtimes as Json[]).some(
      (one) => one.local?.deviceId === deviceId,
    ),
  )

  return { asked, stop: () => client.stop() }
}
