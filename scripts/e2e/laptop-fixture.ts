import { createHash, randomUUID } from 'node:crypto'

import { boxRow, me } from './box-scenarios.ts'
import { instaboxMachines } from './instabox-stub.ts'

import type { Stack } from './stack.ts'

export const LAPTOP = 'E2E laptop'

const GIB = 1024 ** 3

/** A signed-in computer, online until the returned cleanup function is called. */
export async function laptopOnline(
  stack: Stack,
  {
    diskPercent,
    oomKilledAt,
    client,
    app,
    box,
    cliVersion,
    restoreFails,
    busy,
    agentInstances,
    instances,
    heard,
    opens,
    owner = { token: stack.token, deviceId: 'e2e-laptop', label: LAPTOP },
  }: {
    diskPercent?: number
    /** When the host saw the kernel's OOM kill count rise (#4345); sent with each reading. */
    oomKilledAt?: string
    client?: string
    /** Without `update`, a computer that is behind with nothing staged to install. */
    app?: { version: string; update?: { version: string; ready: boolean } }
    /** A running Box of this person's, by label; with `ownerId`, a teammate's Box shared with them. */
    box?: string | { label: string; ownerId: string }
    /** The CLI the host says it runs, as `nuphos agent` reports it. */
    cliVersion?: string
    /** The runtime reports an active turn when queried by a pre-#4011 backend. */
    busy?: boolean
    /** Answer every ACP request after `initialize` as a runtime that cannot restore (#3371). */
    restoreFails?: boolean
    /** The host adds agents of its own, as Desktop 0.125.0 and later do. */
    agentInstances?: boolean
    /** The agents the host says it has added, each signed in unless it says otherwise. */
    instances?: { provider: string; label: string; signedOut?: boolean }[]
    /** Every message the computer is sent, for checking what reached it. */
    heard?: string[]
    /** The host opens each stream the backend asks for and answers nothing on it, so what is sent on one is heard. */
    opens?: boolean
    owner?: { token: string; deviceId: string; label: string }
  } = {},
): Promise<() => void> {
  const { deviceId, authorization, remove } = box
    ? await boxRegistered(stack, box)
    : await laptopRegistered(stack, owner)
  const tunnel = new WebSocket(
    `${stack.apiUrl.replace(/^http/, 'ws')}/agent/devices/${deviceId}/runtime-tunnel`,
    {
      headers: { authorization, ...(client ? { 'x-atlas-client': client } : {}) },
    } as unknown as string[],
  )

  tunnel.addEventListener('message', (event: MessageEvent) => {
    tunnel.send(JSON.stringify({ t: 'pong' }))
    heard?.push(String(event.data))
    if (opens) answerOpen(tunnel, String(event.data))
    if (restoreFails) answerAsOldRuntime(tunnel, String(event.data))
    if (busy) answerAsBusyRuntime(tunnel, String(event.data))
  })
  await new Promise((opened, failed) => {
    tunnel.addEventListener('open', opened)
    tunnel.addEventListener('error', failed)
  })
  tunnel.send(
    JSON.stringify({
      t: 'status',
      status: {
        localMetrics: diskPercent !== undefined,
        app,
        cliVersion,
        agentInstances,
        instances: instances?.map(({ signedOut, ...instance }) => ({
          ...instance,
          instanceId: randomUUID(),
          state: 'ready',
          cli: { installed: true, loggedIn: !signedOut },
        })),
        agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } },
      },
    }),
  )
  if (diskPercent === undefined)
    return () => {
      tunnel.close()
      remove?.()
    }
  const report = () =>
    tunnel.send(
      JSON.stringify({
        t: 'metrics',
        metrics: {
          sampledAt: new Date().toISOString(),
          cpuPercent: 12,
          memory: { used: 6 * GIB, total: 16 * GIB },
          disk: { used: diskPercent * GIB, total: 100 * GIB },
          ...(oomKilledAt ? { oomKilledAt } : {}),
        },
      }),
    )
  // A reading counts as live for 12 seconds.
  const reporting = setInterval(report, 4_000)

  report()

  return () => {
    clearInterval(reporting)
    tunnel.close()
    remove?.()
  }
}

async function laptopRegistered(
  stack: Stack,
  owner: { token: string; deviceId: string; label: string },
) {
  const authorization = `Bearer ${owner.token}`
  const registered = await fetch(`${stack.apiUrl}/agent/devices`, {
    method: 'PUT',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({
      deviceId: owner.deviceId,
      label: owner.label,
      platform: 'darwin',
      allowLocalExec: true,
    }),
  })

  if (!registered.ok) throw new Error(`Registering the laptop answered ${registered.status}`)

  return { deviceId: owner.deviceId, authorization, remove: undefined }
}

/** A running Box, as box-scenarios makes one; `remove` takes it away again. A teammate's is
 *  shared with this person, who may use it but not rename or reshare it. */
async function boxRegistered(stack: Stack, box: string | { label: string; ownerId: string }) {
  const { label, ownerId } = typeof box === 'string' ? { label: box, ownerId: undefined } : box
  const deviceId = randomUUID()
  const sandboxId = `m_e2e_${deviceId.slice(0, 8)}`
  const credential = `nbx_e2e_${randomUUID()}`
  const self = await me(stack)
  const userId = ownerId ?? self

  instaboxMachines.set(sandboxId, { id: sandboxId, state: 'running', operations: [] })
  boxRow(stack.mongoUri, {
    userId,
    deviceId,
    label,
    platform: 'linux',
    allowLocalExec: true,
    credentialHash: createHash('sha256').update(credential).digest('base64url'),
    box: { provider: 'instabox', sandboxId, teamId: stack.teamId, createdBy: userId },
    access: [
      { teamId: stack.teamId, everyone: false, userIds: ownerId ? [self] : [], managerIds: [] },
    ],
  })

  return {
    deviceId,
    authorization: `Bearer ${credential}`,
    remove: () => {
      boxRow(stack.mongoUri, { remove: deviceId })
      instaboxMachines.delete(sandboxId)
    },
  }
}

export const RESTORE_FAILED = 'Could not restore the saved session; it is kept for the next attempt'

// How a runtime without #3373 answered once it could not restore the saved session (#3371).
function answerAsOldRuntime(tunnel: WebSocket, raw: string) {
  const frame = JSON.parse(raw) as { t: string; s?: string; d?: string }
  const reply = (d: unknown) =>
    tunnel.send(JSON.stringify({ t: 'data', s: frame.s, d: JSON.stringify(d) }))

  if (frame.t === 'open') tunnel.send(JSON.stringify({ t: 'opened', s: frame.s }))
  if (frame.t !== 'data' || !frame.d) return
  const request = JSON.parse(frame.d) as { id?: number; method?: string }

  if (request.id === undefined || !request.method) return
  if (request.method === 'initialize')
    reply({
      jsonrpc: '2.0',
      id: request.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          _meta: { 'dev.openab/permissionRelay': true, 'dev.openab/sessionAuthority': 2 },
        },
        authMethods: [],
      },
    })
  else reply({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: RESTORE_FAILED } })
}

/** A mid-turn runtime: lets the cache-clear scenario exercise the old busy refusal. */
function answerOpen(tunnel: WebSocket, raw: string) {
  const frame = JSON.parse(raw) as { t: string; s?: string }

  if (frame.t === 'open') tunnel.send(JSON.stringify({ t: 'opened', s: frame.s }))
}

function answerAsBusyRuntime(tunnel: WebSocket, raw: string) {
  const frame = JSON.parse(raw) as { t: string; s?: string; d?: string }

  if (frame.t === 'open') tunnel.send(JSON.stringify({ t: 'opened', s: frame.s }))
  if (frame.t !== 'data' || !frame.d) return
  const request = JSON.parse(frame.d) as { id?: number; method?: string }

  if (request.id === undefined) return
  const result =
    request.method === 'initialize'
      ? { protocolVersion: 1, agentCapabilities: {}, authMethods: [] }
      : { sessions: [{ state: 'active' }] }

  tunnel.send(
    JSON.stringify({
      t: 'data',
      s: frame.s,
      d: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
    }),
  )
}
