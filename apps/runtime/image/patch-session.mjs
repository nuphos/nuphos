import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const sessions = ['newSession', 'loadSession', 'resumeSession']
const sessionAnchor = (method) => `async ${method}(params) {`
const promptAnchors = (source) => source.match(/async prompt\(params(?:, signal)?\) \{/gu) ?? []

// A changed hook will also trip the pinned digest first. Include its name in
// that error, while keeping the digest mandatory even if all hooks still match.
export function verifyAdapterBundle(source, adapter, expected) {
  if (createHash('sha256').update(source).digest('hex') === expected) return
  const invalid = sessions.filter((method) => source.split(sessionAnchor(method)).length !== 2)
  if (promptAnchors(source).length !== 1) invalid.push('prompt')
  const detail = invalid.length ? ` Missing or ambiguous hooks: ${invalid.join(', ')}.` : ''
  throw new Error(`${adapter} ACP bundle changed; review the Nuphos adapter patches.${detail}`)
}

// Desktop ships only the patched node_modules tree. Keep this small ESM graph
// beside the adapter entry so it can move intact with the cloud or desktop build.
export function installSessionModules(target) {
  const dir = join(dirname(target), 'nuphos-session')
  mkdirSync(dir, { recursive: true })
  for (const file of [
    'runtime-defaults.mjs',
    'session-home.mjs',
    'reply-images.mjs',
    'reply-image-stream.mjs',
    'mcp-bridge-config.mjs',
  ])
    copyFileSync(new URL(file, import.meta.url), join(dir, file))
  return './nuphos-session/runtime-defaults.mjs'
}

export function patchRuntimeDefaults(
  source,
  adapter,
  runtime = new URL('./runtime-defaults.mjs', import.meta.url).href,
) {
  const shebang = source.match(/^#![^\n]*\n/)?.[0] ?? ''
  let body = source.slice(shebang.length)
  for (const method of sessions) {
    const anchor = sessionAnchor(method)
    if (body.split(anchor).length !== 2)
      throw new Error(`Expected exactly one ${adapter} ACP ${method}(params) handler.`)
    body = body.replace(
      anchor,
      `${anchor}
        return nuphosRunSession(this, params, '${method}', nuphosSessionSkills);
    }
    async nuphos_${method}(params, nuphosRestorePhase) {`,
    )
  }
  // Desktop substitutes its own skills sync here, before shipping the adapter.
  return `${shebang}import { nuphosRunSession, nuphosSyncRuntimeSkills } from ${JSON.stringify(runtime)};
async function nuphosSessionSkills(params) {
    await nuphosSyncRuntimeSkills(params);
}
${body}`
}

// Before every prompt of a live session, the team skills are re-synced, and for Claude
// the personal skills too, since the sender of a turn may differ from the last one's.
// The session picks the change up from disk. Strict on purpose: losing this silently
// would leave one member's skills in place for the next. A steer that starts a prompt
// of its own (`nuphosSteer`) brings no credential, so it goes out on what is there.
export function patchSkillsRefresh(source, adapter) {
  const anchors = promptAnchors(source)

  if (anchors.length !== 1) throw new Error(`Expected exactly one ${adapter} ACP prompt handler.`)

  return source.replace(
    anchors[0],
    `${anchors[0]}\n        if (!params.nuphosSteer) await globalThis.nuphosRefreshSkills?.(this, params);`,
  )
}
