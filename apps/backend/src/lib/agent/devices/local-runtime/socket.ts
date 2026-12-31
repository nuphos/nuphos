import { randomUUID } from 'node:crypto'

import { errorTelemetryProperties, logEvent } from '@/lib/observability'

import { parseLocalRuntimeUrl, purposeFromProtocols } from './address'
import { hear, sendHere, tunnelBus } from './bus'
import { runtimePresenceStore } from './presence'
import { holderChannel, streamChannel } from './protocol'

import type { TunnelBus } from './bus'
import type { LocalRuntimePresence, LocalRuntimePresenceStore } from './presence'
import type {
  HolderMessage,
  LocalAgentProvider,
  LocalRuntimeStatus,
  TunnelPurpose,
} from './protocol'
import type { StreamMessage } from './stream-relay'
import type { EncryptedTurn } from '@/lib/team-encryption'

type SocketEvent = { data?: unknown; code?: number; reason?: string }
type Listener = (event: SocketEvent) => void

export type DeviceRuntimeSocketDeps = {
  bus: TunnelBus
  presence: LocalRuntimePresenceStore
  livenessMs?: number
  closeRetryMs?: number
}

export type DeviceStreamTarget = {
  /** The transport owner: routes to the tunnel, grants nothing. */
  userId: string
  /** Who this stream acts for, already authorized by the caller. */
  actorId: string
  deviceId: string
  teamId: string
  purpose: TunnelPurpose
  provider?: LocalAgentProvider
  instanceId?: string
  /** The encrypted conversation a tool call is sealed for; its computer must be able to open it. */
  e2e?: EncryptedTurn
}

const CONNECTING = 0
const OPEN = 1
const CLOSED = 3
const DEFAULT_LIVENESS_MS = 10_000
// A close the holder missed leaves the computer's side open, and the runtime
// waiting on it; it is sent again until a holder hears it.
const CLOSE_RETRY_MS = 1_000
const CLOSE_RETRIES = 30
const OFFLINE_REASON = 'The computer running this agent is offline'

/** Closes a stream the computer is online for but cannot take, such as a terminal on a Box. */
export const UNSUPPORTED_CLOSE_CODE = 4400
const CAPABILITY: Partial<Record<TunnelPurpose, keyof LocalRuntimeStatus>> = {
  attachments: 'localAttachments',
  exec: 'localExec',
  upload: 'localUpload',
  download: 'localDownload',
  terminal: 'localTerminal',
  cua: 'localCua',
  browser: 'localBrowser',
  browserView: 'localBrowserView',
  instances: 'agentInstances',
}

/** Why a connected computer cannot take this stream; the person still reads "offline". */
function refusal(status: LocalRuntimeStatus | undefined, target: DeviceStreamTarget) {
  const capability = CAPABILITY[target.purpose]

  if (capability && status?.[capability] !== true) return 'capability_missing'
  if (target.e2e && status?.sealedTools !== true) return 'capability_missing'
  if (
    target.instanceId !== undefined &&
    !status?.instances?.some(
      (instance) =>
        instance.instanceId === target.instanceId && instance.provider === target.provider,
    )
  ) {
    return 'instance_missing'
  }
}

/**
 * A WebSocket-shaped ACP stream to a computer's local runtime, carried over the
 * tunnel that computer holds on whichever replica it reached.
 */
export class DeviceRuntimeSocket {
  readyState = CONNECTING
  readonly protocol = 'acp.v1'
  private readonly listeners = new Map<string, Set<Listener>>()
  private readonly streamId = randomUUID()
  private unsubscribe: (() => void) | undefined
  private liveness: ReturnType<typeof setInterval> | undefined
  private conn: string | undefined

  constructor(
    private readonly target: DeviceStreamTarget,
    private readonly deps: DeviceRuntimeSocketDeps,
  ) {}

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set()

    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  send(data: string): void {
    if (this.readyState !== OPEN) throw new Error('Local runtime stream is not open')
    const message = { t: 'data', s: this.streamId, d: data, conn: this.conn } as const

    // A tunnel held on this replica takes it directly; any other needs the bus.
    if (!this.conn || !sendHere(this.deps.bus, this.conn, message)) void this.toHolder(message)
  }

  close(): void {
    if (this.readyState === CLOSED) return
    this.finish(1000, '')
    void this.closeOnHolder()
  }

  /** Logs which check found the computer unreachable, since the person only sees "offline". */
  private fail(stage: 'connect' | 'liveness' | 'send', cause: string, error?: unknown): void {
    const { userId, deviceId, teamId, purpose, provider, instanceId } = this.target

    logEvent('warn', 'agent.local_runtime.stream_failed', {
      user_id: userId,
      device_id: deviceId,
      team_id: teamId,
      purpose,
      provider,
      instance_id: instanceId,
      stage,
      cause,
      ...(error === undefined ? {} : errorTelemetryProperties(error)),
    })
    this.finish(
      cause === 'capability_missing' ? UNSUPPORTED_CLOSE_CODE : 1006,
      error instanceof Error ? error.message : OFFLINE_REASON,
    )
  }

  private emit(type: string, event: SocketEvent): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  /** A frame no holder received is lost, so the stream ends instead of carrying on without it. */
  private async toHolder(message: HolderMessage): Promise<void> {
    const delivered = await this.publishToHolder(message)

    if (delivered || this.readyState === CLOSED) return
    this.fail('send', 'undelivered')
    void this.closeOnHolder()
  }

  private publishToHolder(message: HolderMessage): Promise<boolean> {
    return this.deps.bus
      .publish(holderChannel(this.target.userId, this.target.deviceId), JSON.stringify(message))
      .then(
        (received) => received > 0,
        () => false,
      )
  }

  private async closeOnHolder(): Promise<void> {
    for (let attempt = 0; attempt < CLOSE_RETRIES; attempt++) {
      if (await this.publishToHolder({ t: 'close', s: this.streamId })) return
      await new Promise((resolve) => setTimeout(resolve, this.deps.closeRetryMs ?? CLOSE_RETRY_MS))
    }
  }

  private finish(code: number, reason: string): void {
    if (this.readyState === CLOSED) return
    this.readyState = CLOSED
    clearInterval(this.liveness)
    this.unsubscribe?.()
    this.emit('close', { code, reason })
  }

  private onStream = (message: StreamMessage | undefined) => {
    if (!message || this.readyState === CLOSED) return
    if (message.t === 'opened') {
      this.readyState = OPEN
      this.emit('open', {})
    } else if (message.t === 'data') this.emit('message', { data: message.d })
    else if (message.t === 'close') void this.closed(message.code ?? 1006, message.reason ?? '')
  }

  private async closed(code: number, reason: string): Promise<void> {
    if (this.readyState === CONNECTING && this.moved(await this.presence())) return
    this.finish(code, reason)
  }

  private presence(): Promise<LocalRuntimePresence | null> {
    return this.deps.presence.get(this.target.userId, this.target.deviceId).catch(() => null)
  }

  /**
   * A stream the computer has not opened yet lost nothing, so when another tunnel took the
   * computer over it opens there instead of failing (#3648).
   */
  private moved(presence: LocalRuntimePresence | null): boolean {
    if (!presence || presence.conn === this.conn || this.readyState !== CONNECTING) return false
    this.openOn(presence.conn).catch((error: unknown) => {
      this.fail('send', 'error', error)
    })

    return true
  }

  private async openOn(conn: string): Promise<void> {
    const { userId, deviceId, ...stream } = this.target

    this.conn = conn
    await this.deps.bus.publish(
      holderChannel(userId, deviceId),
      JSON.stringify({ t: 'open', s: this.streamId, conn, ...stream } satisfies HolderMessage),
    )
  }

  async connect(): Promise<void> {
    const { userId, deviceId } = this.target

    try {
      const presence = await this.deps.presence.get(userId, deviceId)
      const cause = presence ? refusal(presence.status, this.target) : 'no_presence'

      if (!presence || cause) {
        this.fail('connect', cause ?? 'no_presence')

        return
      }
      this.unsubscribe = await hear(
        this.deps.bus,
        streamChannel(this.streamId),
        this.streamId,
        this.onStream,
      )
      if (this.readyState === CLOSED) {
        this.unsubscribe()

        return
      }
      await this.openOn(presence.conn)
      if (this.readyState === CLOSED) return
      this.liveness = setInterval(
        () => void this.checkLiveness(),
        this.deps.livenessMs ?? DEFAULT_LIVENESS_MS,
      )
    } catch (error) {
      this.fail('connect', 'error', error)
    }
  }

  private async checkLiveness(): Promise<void> {
    const { userId, deviceId } = this.target
    const presence = await this.deps.presence
      .get(userId, deviceId, { orThrow: true })
      // A failed read is not an offline computer: the next round asks again.
      .catch(() => undefined)

    if (presence === undefined) return
    if (presence?.conn === this.conn || this.readyState === CLOSED || this.moved(presence)) return
    this.fail('liveness', presence ? 'tunnel_replaced' : 'no_presence')
    void this.closeOnHolder()
  }
}

export function openLocalRuntimeSocket(
  url: string,
  protocols: string[],
  deps: DeviceRuntimeSocketDeps = { bus: tunnelBus(), presence: runtimePresenceStore() },
): DeviceRuntimeSocket {
  const target = parseLocalRuntimeUrl(url)

  if (!target) throw new Error('Invalid local runtime address')

  const socket = new DeviceRuntimeSocket(
    { ...target, purpose: purposeFromProtocols(protocols) },
    deps,
  )

  void socket.connect()

  return socket
}
