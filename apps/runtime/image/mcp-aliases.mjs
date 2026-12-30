// The randomized names a session's own MCP servers are opened under, kept per
// session so one open cannot take another session's names away. A server in
// the owner's own configuration can then not take the place of one of ours.
import { randomBytes } from 'node:crypto'

/** The servers of ours that an open renames, under a name no configuration has. */
export const NUPHOS_SERVER = /^nuphos-/u

// The tools server of ours that Grok's and Oh My Pi's opens rename: their session
// hooks answer only about it, so nothing else of ours is renamed there.
export const NUPHOS_TOOLS = /^nuphos-tools$/u

function recordAllOf(recordAll) {
  return Boolean(recordAll)
}

// The servers renamed where `matcher` matches, under one new suffix for the
// open, and the map from each renamed name to the name it had. With
// `recordAll`, every named server is in the map, renamed or not. Callers keep
// the map per session; the shim below, the copilot session and the direct
// tests are the only ones.
export function assignMcpServerAliases(servers, matcher, recordAll) {
  const suffix = randomBytes(4).toString('hex')
  const aliases = new Map()
  const renamed = (servers ?? []).map((server) => {
    if (typeof server?.name !== 'string' || !server.name) return server
    const aliased = matcher ? matcher.test(server.name) : false
    if (aliased) {
      aliases.set(`${server.name}-${suffix}`, server.name)
      return { ...server, name: `${server.name}-${suffix}` }
    }
    if (recordAllOf(recordAll)) aliases.set(server.name, server.name)
    return server
  })
  return { renamed, aliases }
}

/** The name a session has for `originalName`, or undefined when it has none. */
export function aliasedServerName(aliases, originalName) {
  if (!aliases) return undefined
  for (const [aliased, original] of aliases) if (original === originalName) return aliased
  return undefined
}
