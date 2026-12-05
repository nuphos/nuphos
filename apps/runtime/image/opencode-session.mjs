// OpenCode can retry a free-tier refusal inside an open prompt without another ACP update.
// Its loopback status endpoint gives the session-specific retry reason without parsing logs.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'

// The provider skills the backend names as unselected for this conversation
// (NUPHOS_HIDDEN_SKILLS) are denied, which also leaves them out of OpenCode's skill list,
// as the Claude Code session already does.
export function openCodeHiddenSkills(env, hiddenSkills = '') {
  const hidden = String(hiddenSkills).split(',').filter(Boolean)
  if (!hidden.length) return {}
  let config = {}
  try {
    config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}')
  } catch {
    return {}
  }
  const rules =
    typeof config.permission === 'string' ? { '*': config.permission } : (config.permission ?? {})
  const { skill: _, ...permission } = rules
  // OpenCode applies the last rule that matches. Every rule it weighs for a skill (`skill` and
  // wildcards such as `*`) is copied, in order, to a `skill` entry placed last, which keeps
  // each skill's decision; the denials then go after them.
  const skill = {}
  for (const [key, value] of Object.entries(rules))
    if (openCodePattern(key).test('skill'))
      for (const [pattern, action] of Object.entries(
        typeof value === 'string' ? { '*': value } : value,
      )) {
        delete skill[pattern]
        skill[pattern] = action
      }
  for (const name of hidden) delete skill[name]
  // A name such as `365` always comes first in a JSON object, before any rule it followed:
  // then the order cannot be kept, and the policy stays as it was.
  if ([...Object.keys(skill), ...hidden].some((name) => /^(0|[1-9]\d*)$/.test(name))) return {}

  return {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...config,
      permission: {
        ...permission,
        skill: { ...skill, ...Object.fromEntries(hidden.map((name) => [name, 'deny'])) },
      },
    }),
  }
}

// OpenCode's wildcard: `*` is any run of characters and `?` one.
const openCodePattern = (pattern) =>
  new RegExp(
    '^' +
      pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.') +
      '$',
    's',
  )

export function openCodeStatusRefusal(status, sessionId) {
  const entry = status?.[sessionId]

  if (entry?.type !== 'retry') return undefined
  if (
    entry.action?.reason !== 'free_tier_limit' &&
    !/^free usage limit reached\b/i.test(entry.message ?? '')
  )
    return undefined
  return typeof entry.message === 'string' && entry.message.trim() ? entry.message : undefined
}

/** Choose a loopback port and a fresh password for one OpenCode process. */
export async function openCodeEndpoint() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  return { port, password: randomBytes(24).toString('hex') }
}

/** An unavailable or malformed endpoint is not a reason to end a turn. */
export async function openCodeRefusal(endpoint, sessionId, directory) {
  try {
    const query = directory ? `?directory=${encodeURIComponent(directory)}` : ''
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/session/status${query}`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`opencode:${endpoint.password}`).toString('base64')}`,
      },
      signal: AbortSignal.timeout(1500),
    })
    if (!response.ok) return undefined
    return openCodeStatusRefusal(await response.json(), sessionId)
  } catch {
    return undefined
  }
}
