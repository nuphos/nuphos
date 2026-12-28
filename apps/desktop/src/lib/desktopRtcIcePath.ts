export type IceCandidateType = 'host' | 'srflx' | 'prflx' | 'relay'
export type IceRelayProtocol = 'udp' | 'tcp' | 'tls'
export type IcePathKind = 'direct' | 'stun' | 'relay'

/**
 * Selected ICE path summary for one desktop WebRTC stream (#7719).
 * Carries only candidate types, relay transport, and RTT so no network
 * addresses leave the device.
 */
export type DesktopRtcIcePath = {
  path: IcePathKind
  localType: IceCandidateType
  remoteType: IceCandidateType
  relayProtocol?: IceRelayProtocol
  rttMs: number | null
}

type StatsRecord = Record<string, unknown>

const CANDIDATE_TYPES = new Set<string>(['host', 'srflx', 'prflx', 'relay'])
const RELAY_PROTOCOLS = new Set<string>(['udp', 'tcp', 'tls'])

function asRecord(value: unknown): StatsRecord | undefined {
  if (typeof value !== 'object' || value === null) return undefined

  return value as StatsRecord
}

function parseCandidateType(value: unknown): IceCandidateType | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.toLowerCase()

  return CANDIDATE_TYPES.has(normalized) ? (normalized as IceCandidateType) : undefined
}

function parseRelayProtocol(value: unknown): IceRelayProtocol | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.toLowerCase()

  return RELAY_PROTOCOLS.has(normalized) ? (normalized as IceRelayProtocol) : undefined
}

function parseRttMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null

  return Math.round(value * 10_000) / 10
}

/**
 * Maps a local and remote ICE candidate pair onto the three transport classes
 * tracked for remote desktop streams: direct, STUN-assisted, or TURN relay.
 */
export function classifyIcePath(
  localType: IceCandidateType,
  remoteType: IceCandidateType,
): IcePathKind {
  if (localType === 'relay' || remoteType === 'relay') return 'relay'
  if (localType === 'srflx' || remoteType === 'srflx') return 'stun'

  return 'direct'
}

function indexStats(report: Iterable<unknown>): Map<string, StatsRecord> {
  const byId = new Map<string, StatsRecord>()

  for (const entry of report) {
    const raw = Array.isArray(entry) ? entry[1] : entry
    const stat = asRecord(raw)

    if (!stat || typeof stat.id !== 'string') continue
    byId.set(stat.id, stat)
  }

  return byId
}

function findSelectedPair(byId: Map<string, StatsRecord>): StatsRecord | undefined {
  for (const stat of byId.values()) {
    if (stat.type !== 'transport' || typeof stat.selectedCandidatePairId !== 'string') continue
    const pair = byId.get(stat.selectedCandidatePairId)

    if (pair?.type === 'candidate-pair') return pair
  }

  let nominated: StatsRecord | undefined

  for (const stat of byId.values()) {
    if (stat.type !== 'candidate-pair') continue
    if (stat.selected === true) return stat
    if (!nominated && stat.nominated === true && stat.state === 'succeeded') nominated = stat
  }

  return nominated
}

function extractRelayProtocol(
  localType: IceCandidateType,
  remoteType: IceCandidateType,
  local: StatsRecord,
  remote: StatsRecord,
): IceRelayProtocol | undefined {
  if (localType === 'relay') {
    const localProto = parseRelayProtocol(local.relayProtocol)

    if (localProto) return localProto
  }

  if (remoteType === 'relay') return parseRelayProtocol(remote.relayProtocol)

  return undefined
}

/**
 * Extracts the selected ICE candidate pair's path type, relay protocol (when
 * relayed), and current RTT in milliseconds from an `RTCStatsReport`.
 */
export function selectedIcePathFromStats(report: Iterable<unknown>): DesktopRtcIcePath | null {
  const byId = indexStats(report)
  const pair = findSelectedPair(byId)

  if (!pair) return null
  if (typeof pair.localCandidateId !== 'string' || typeof pair.remoteCandidateId !== 'string') {
    return null
  }
  const local = byId.get(pair.localCandidateId)
  const remote = byId.get(pair.remoteCandidateId)

  if (!local || !remote) return null
  const localType = parseCandidateType(local.candidateType)
  const remoteType = parseCandidateType(remote.candidateType)

  if (!localType || !remoteType) return null
  const path = classifyIcePath(localType, remoteType)
  const relayProtocol =
    path === 'relay' ? extractRelayProtocol(localType, remoteType, local, remote) : undefined
  const rttMs = parseRttMs(pair.currentRoundTripTime)

  return relayProtocol
    ? { path, localType, remoteType, relayProtocol, rttMs }
    : { path, localType, remoteType, rttMs }
}

/** Formats an ICE path summary for developer diagnostics and measurement logs. */
export function formatDesktopRtcIcePath(info: DesktopRtcIcePath): string {
  const pathLabel = info.relayProtocol ? `${info.path}/${info.relayProtocol}` : info.path
  const rttLabel = info.rttMs === null ? 'n/a' : `${String(info.rttMs)}ms`

  return `${pathLabel} (${info.localType} -> ${info.remoteType}) rtt=${rttLabel}`
}

export function sameDesktopRtcIcePath(
  previous: DesktopRtcIcePath | undefined,
  next: DesktopRtcIcePath,
): boolean {
  if (!previous) return false

  return (
    previous.path === next.path &&
    previous.localType === next.localType &&
    previous.remoteType === next.remoteType &&
    previous.relayProtocol === next.relayProtocol &&
    previous.rttMs === next.rttMs
  )
}
