// Process-wide lifecycle state. Flipped on the first SIGTERM/SIGINT so the
// readiness probe can return 503 before we actually stop accepting traffic,
// giving the load balancer time to deregister this pod from the Service.

let _shuttingDown = false

export function isShuttingDown(): boolean {
  return _shuttingDown
}

export function markShuttingDown(): void {
  _shuttingDown = true
}

// Reads use only agent_resource_links (#7217), so a replica takes traffic only once
// the embedded links an older release left behind are moved. Until then, a webhook
// for a conversation not yet moved would find no recipients and be lost.
let _resourceLinksMoved = false

export function resourceLinksMoved(): boolean {
  return _resourceLinksMoved
}

export function markResourceLinksMoved(): void {
  _resourceLinksMoved = true
}

/**
 * Abort reason for a run a draining replica lets go of. The runtime keeps the
 * turn going; another replica picks up its remaining output.
 */
export class RunHandoff extends Error {
  override name = 'RunHandoff'
}
