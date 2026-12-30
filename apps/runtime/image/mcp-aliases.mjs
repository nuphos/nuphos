// The randomized names a session's own MCP servers are opened under, kept per
// session so one open cannot take another session's names away. A server in
// the owner's own configuration can then not take the place of one of ours.
import { randomBytes } from 'node:crypto'

/** The servers of ours that an open renames, under a name no configuration has. */
export const NUPHOS_SERVER = /^nuphos-/u

function serverMatches(matcher, name) {
  if (matcher === undefined || matcher === null) return NUPHOS_SERVER.test(name)
  if (matcher instanceof RegExp) {
    matcher.lastIndex = 0
    return matcher.test(name)
  }
  if (typeof matcher === 'function') return Boolean(matcher(name))
  if (typeof matcher === 'string') return name === matcher
  if (typeof matcher === 'object') {
    const inner = matcher.rename ?? matcher.test ?? matcher.matcher
    if (inner !== undefined) return serverMatches(inner, name)
  }
  return false
}

function recordAllOf(matcher, options) {
  if (options?.recordAll !== undefined) return Boolean(options.recordAll)
  if (matcher && typeof matcher === 'object' && !(matcher instanceof RegExp))
    return Boolean(matcher.recordAll)
  return false
}

// The servers renamed where `matcher` matches, under one new suffix for the
// open, and the map from each renamed name to the name it had. With
// `recordAll`, every named server is in the map, renamed or not.
export function assignMcpServerAliases(servers, matcher, options) {
  const recordAll = recordAllOf(matcher, options)
  const suffix = randomBytes(4).toString('hex')
  const aliases = new Map()
  const renamed = (servers ?? []).map((server) => {
    if (typeof server?.name !== 'string' || !server.name) return server
    const aliased = serverMatches(matcher, server.name) ? `${server.name}-${suffix}` : server.name
    if (aliased !== server.name || recordAll) aliases.set(aliased, server.name)
    return aliased === server.name ? server : { ...server, name: aliased }
  })
  return { servers: renamed, aliases }
}

// The alias maps of the sessions one shim process has open, by session key.
// `assign` replaces a key's map, clearing it when no server matches.
// `resolve` falls back to the latest session only when the key is undefined.
export function createMcpAliasStore() {
  const byKey = new Map()
  let latestKey
  let hasLatest = false

  // The last key assigned, kept at the end of the map at every assign.
  const noteLatest = () => {
    hasLatest = false
    latestKey = undefined
    for (const key of byKey.keys()) {
      latestKey = key
      hasLatest = true
    }
  }

  return {
    assign(key, servers, matcher, options) {
      const result = assignMcpServerAliases(servers, matcher, options)
      byKey.delete(key)
      if (result.aliases.size) byKey.set(key, result.aliases)
      noteLatest()
      return result.servers
    },

    resolve(key) {
      if (key !== undefined) return byKey.get(key) ?? new Map()
      if (hasLatest) return byKey.get(latestKey) ?? new Map()
      return new Map()
    },

    has(key) {
      return byKey.has(key)
    },

    // The open's provisional key takes the session's own, replacing any map
    // that session had: it opened again, with these servers or none.
    rebind(oldKey, newKey) {
      if (oldKey === newKey) return byKey.get(newKey) ?? new Map()
      const aliases = byKey.get(oldKey)
      byKey.delete(oldKey)
      byKey.delete(newKey)
      if (aliases) byKey.set(newKey, aliases)
      noteLatest()
      return byKey.get(newKey) ?? new Map()
    },

    clear(...keys) {
      if (!keys.length) byKey.clear()
      else for (const key of keys) byKey.delete(key)
      noteLatest()
    },
  }
}

// The map an `offers` call answers by: the map given, or a store's map for
// the message's session. With neither, the last session the fallback opened.
export function aliasMapFor(input, sessionId, fallbackStore) {
  if (input instanceof Map) return input
  if (typeof input?.resolve === 'function') return input.resolve(sessionId)
  if (typeof input === 'string') return fallbackStore?.resolve(input) ?? new Map()
  if (!fallbackStore) return new Map()

  const bySession = sessionId === undefined ? undefined : fallbackStore.resolve(sessionId)
  if (bySession?.size) return bySession
  return fallbackStore.resolve()
}

/** The name a session has for `originalName`, or undefined when it has none. */
export function aliasedServerName(aliases, originalName) {
  if (!aliases) return undefined
  for (const [aliased, original] of aliases) if (original === originalName) return aliased
  return undefined
}

function storeAndKey(aliasArg, keyArg, fallbackStore) {
  if (aliasArg instanceof Map) return { map: aliasArg }
  if (typeof aliasArg?.assign === 'function')
    return { store: aliasArg, key: keyArg === undefined ? undefined : keyArg }
  if (typeof keyArg?.assign === 'function')
    return { store: keyArg, key: aliasArg === undefined ? undefined : aliasArg }
  if (aliasArg !== undefined) return { store: fallbackStore, key: aliasArg }
  return { store: fallbackStore, key: undefined }
}

// `servers` opened with their aliases recorded for a session: in the map
// given, in a store under a key, or in the fallback for a caller with
// neither. The shim passes its own store and the session's key.
export function serversWithMcpAliases(servers, matcher, aliasArg, keyArg, fallbackStore, options) {
  const { map, store, key } = storeAndKey(aliasArg, keyArg, fallbackStore)
  if (map) {
    const result = assignMcpServerAliases(servers, matcher, options)
    map.clear()
    for (const [aliased, original] of result.aliases) map.set(aliased, original)
    return result.servers
  }
  return store.assign(key, servers, matcher, options)
}
