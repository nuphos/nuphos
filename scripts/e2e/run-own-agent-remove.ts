// `bun scripts/e2e/run-own-agent-remove.ts`: a computer lists only the agents it keeps (#6501),
// removed ones stay removed without touching its own logins, and its own sign-in relinks them
// under the same runtime id. All fictional.
import { execFile } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { backendLines, backendLog } from './backend-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { DESKTOP_DIR, startSecondComputer } from './second-computer.ts'
import { startStack } from './stack.ts'
import { fixtureBundle } from './tunnel-scenarios.ts'

import type { Client } from './binding-access-scenarios.ts'
import type { Stack } from './stack.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')
const LOCAL_RUNTIME = join(BACKEND_DIR, 'src', 'lib', 'agent', 'devices', 'local-runtime')
// The real OpenCode, signed in nowhere: it runs on its free models, so it once listed itself.
const OPENCODE = process.env.E2E_OPENCODE ?? '/data/home/.npm-global/bin/opencode'
const CODEX_LOGIN = JSON.stringify({ OPENAI_API_KEY: 'sk-fictional-e2e' })

type Computer = { ownerId: string; deviceId: string }

// As a backend replica asks the host: what it last reported, or the app's "use this computer's
// sign-in", which the app sends over its own channel to the same handler.
const REPLICA = `
  import { requestInstances } from '${LOCAL_RUNTIME}/instances.ts'
  import { runtimePresenceStore } from '${LOCAL_RUNTIME}/presence.ts'
  const [action, userId, deviceId, teamId, provider] = process.argv.slice(1)
  const target = { userId, actorId: userId, deviceId, teamId }
  try {
    if (action === 'status') {
      const presence = await runtimePresenceStore().get(userId, deviceId)
      console.log(JSON.stringify(presence?.status ?? null))
    } else await requestInstances(target, { method: 'adopt', provider }, { timeoutMs: 45_000 })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  process.exit(0)`

async function asBackend(stack: Stack, computer: Computer, action: string, provider = '') {
  const { stdout } = await promisify(execFile)(
    'bun',
    ['-e', REPLICA, action, computer.ownerId, computer.deviceId, stack.teamId, provider],
    { cwd: BACKEND_DIR, env: { ...process.env, ...stack.backendEnv }, timeout: 60_000 },
  )

  return stdout.trim()
}

const inventoryOf = async (stack: Stack, computer: Computer) =>
  (
    JSON.parse((await asBackend(stack, computer, 'status')) || 'null') as {
      agentInventory?: string[]
    } | null
  )?.agentInventory

/** The ids the team's runtime list shows for this computer. */
async function listed(stack: Stack, owner: Client, computer: Computer): Promise<string[]> {
  const { runtimes } = (await owner('GET', `/teams/${stack.teamId}/agent-runtimes`)).body as {
    runtimes: { id: string }[]
  }

  return runtimes
    .map((runtime) => runtime.id)
    .filter((id) => id.startsWith(`local_${computer.ownerId}_${computer.deviceId}`))
    .sort()
}

/** The fixture's Claude Code beside the real Codex and OpenCode adapters, so each can start. */
function bundle(stack: Stack): string {
  const root = fixtureBundle(stack, 'own-agents')
  const real = join(DESKTOP_DIR, 'build', 'local-runtime', 'linux-x64')
  const manifest = (dir: string) =>
    JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as {
      adapters: Record<string, unknown>
    }
  const own = manifest(root)

  for (const provider of ['codex', 'opencode']) {
    cpSync(join(real, 'adapters', provider), join(root, 'adapters', provider), { recursive: true })
    own.adapters[provider] = manifest(real).adapters[provider]
  }
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(own))

  return root
}

const answers = (from: number) =>
  backendLog(from).filter((line) => line.includes('"event":"agent.chat.first_output"')).length

let failed = false

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack({ redis: true })
  const owner = client(stack.apiUrl, stack.token)
  const me = (await owner('GET', '/auth/me')).body as { user?: { id: string }; id?: string }
  const ownerId = me.user?.id ?? me.id ?? ''
  let home = ''
  let agentHome = ''
  // Claude Code and Codex signed in on this computer; OpenCode installed but never set up.
  const computer = await startSecondComputer(stack, 'E2E own agents', {
    runtimeDir: bundle(stack),
    prepare: (dir, data) => {
      const bin = join(dir, '.local', 'bin')
      const claudeHome = join(data, 'users', ownerId, 'claude-home')

      home = dir
      agentHome = data
      mkdirSync(bin, { recursive: true })
      copyFileSync(join(import.meta.dirname, 'fixture-claude.mjs'), join(bin, 'claude'))
      copyFileSync(join(import.meta.dirname, 'fixture-codex.mjs'), join(bin, 'codex'))
      chmodSync(join(bin, 'claude'), 0o755)
      chmodSync(join(bin, 'codex'), 0o755)
      symlinkSync(OPENCODE, join(bin, 'opencode'))
      mkdirSync(claudeHome, { recursive: true })
      writeFileSync(
        join(claudeHome, '.credentials.json'),
        JSON.stringify({ claudeAiOauth: { accessToken: 'e2e', subscriptionType: 'max' } }),
      )
      mkdirSync(join(dir, '.codex'), { recursive: true })
      writeFileSync(join(dir, '.codex', 'auth.json'), CODEX_LOGIN)
    },
  })
  const target = { ownerId, deviceId: computer.deviceId }
  const userDir = join(agentHome, 'users', ownerId)
  const claude = `local_${ownerId}_${computer.deviceId}`
  const codex = `${claude}_codex`
  const ownLogin = join(home, '.codex', 'auth.json')
  const expectListed = async (what: string, ids: string[]) => {
    await until(what, async () => {
      const seen = await listed(stack, owner, target)

      if (JSON.stringify(seen) !== JSON.stringify(ids))
        throw new Error(`listed ${JSON.stringify(seen)}`)

      return true
    })
  }

  // c) The first start imports the signed-in CLIs; an OpenCode nobody set up is not listed.
  await until(
    'the computer to report its agents',
    async () => (await inventoryOf(stack, target)) !== undefined,
  )
  must(
    JSON.stringify(await inventoryOf(stack, target)) === JSON.stringify(['claude-code', 'codex']),
    `the computer to list Claude Code and Codex only, got ${JSON.stringify(await inventoryOf(stack, target))}`,
  )
  await expectListed('the team to see Claude Code and Codex', [claude, codex])
  must(
    JSON.parse(readFileSync(join(userDir, 'agents.json'), 'utf8')).agents.join() ===
      'claude-code,codex',
    'agents.json to keep the two',
  )
  console.log('PASS c) the first start lists the signed-in CLIs, not an unconfigured OpenCode')

  // d) A Bot on Claude Code under the id it always had answers.
  const { sessionId: channel } = (
    await owner('POST', '/agent/channels', { teamId: stack.teamId, title: 'Ops' })
  ).body as { sessionId: string }
  const bot = await owner('POST', '/agent/bots', {
    teamId: stack.teamId,
    title: 'Ops Bot',
    agentRuntime: 'claude-code',
    runtimeId: claude,
  })

  must(bot.status === 201, `a Bot, got ${String(bot.status)} ${bot.text}`)
  const joined = await owner('POST', `/agent/conversations/${channel}/agents`, {
    teamId: stack.teamId,
    sessionId: (bot.body as { sessionId: string }).sessionId,
  })

  must(joined.status < 300, `the Bot to join, got ${String(joined.status)} ${joined.text}`)
  const ask = async (text: string) => {
    const mark = backendLines()

    await owner('POST', `/agent/conversations/${channel}/channel-messages`, {
      teamId: stack.teamId,
      text,
    })
    await until('the Bot to answer', async () => answers(mark) > 0)
  }

  await ask('Status?')
  console.log(
    `PASS d) the Bot on ${claude.replace(ownerId, '<owner>').replace(computer.deviceId, '<device>')} answers`,
  )

  // a) Removing each makes it go and stay gone; the computer's own Codex login stays.
  for (const [provider, id, kept] of [
    ['codex', codex, [claude]],
    ['claude-code', claude, []],
  ] as const) {
    const removed = await owner(
      'DELETE',
      `/agent/devices/${computer.deviceId}/agents/${provider}?teamId=${stack.teamId}`,
    )

    must(
      removed.status === 204,
      `${provider} to be removed, got ${String(removed.status)} ${removed.text}`,
    )
    await expectListed(`${provider} to leave the list`, [...kept])
    // Its settings go. Its home comes back empty but for a link to the computer's own Codex login,
    // which is what lets "+" offer that sign-in again; it never holds a copy.
    must(!existsSync(join(userDir, `openab-home-${provider}`)), `${provider}'s settings to go`)
    must(
      !JSON.parse(readFileSync(join(userDir, 'agents.json'), 'utf8')).agents.includes(provider),
      `agents.json to drop ${provider}`,
    )
    if (provider === 'codex') {
      const auth = join(userDir, 'codex-home', 'auth.json')

      must(
        !existsSync(auth) || lstatSync(auth).isSymbolicLink(),
        'Codex to keep no copy of the login',
      )
    } else
      must(
        !existsSync(join(userDir, 'claude-home', '.credentials.json')),
        "Claude Code's sign-in to go",
      )
    must(readFileSync(ownLogin, 'utf8') === CODEX_LOGIN, "the computer's own Codex login to stay")
    must(!(await listed(stack, owner, target)).includes(id), `${id} not to be listed`)
  }
  await computer.stop()
  await computer.start()
  await until(
    'the restarted computer to report its agents',
    async () => JSON.stringify(await inventoryOf(stack, target)) === '[]',
  )
  await new Promise((settle) => setTimeout(settle, 10_000))
  must((await listed(stack, owner, target)).length === 0, 'neither to come back after a restart')
  must(readFileSync(ownLogin, 'utf8') === CODEX_LOGIN, "the computer's own Codex login to stay")
  console.log('PASS a) removed agents stay removed across a restart; ~/.codex/auth.json is intact')

  // b) The computer's own sign-in links each again, under the same id. Claude Code's lives in the
  // Keychain on a Mac, which removing never touches; here its CLI reads it from the agent's home.
  await asBackend(stack, target, 'adopt', 'codex')
  await expectListed('Codex to be listed again', [codex])
  const claudeHome = join(userDir, 'claude-home')

  mkdirSync(claudeHome, { recursive: true })
  writeFileSync(
    join(claudeHome, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'e2e', subscriptionType: 'max' } }),
  )
  await asBackend(stack, target, 'adopt', 'claude-code')
  await expectListed('Claude Code to be listed again', [claude, codex])
  console.log("PASS b) the computer's own sign-in relinks each under the same runtime id")

  // d) The Bot's conversation goes on with the relinked Claude Code.
  await ask('Still there?')
  console.log('PASS d) the old conversation continues on the relinked agent')
  await computer.stop()
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await stopAll()
}
process.exit(failed ? 1 : 0)
