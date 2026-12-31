// Break the pre-existing routes/agent constants ↔ run-pump-helpers init-order
// cycle the composer's imports would otherwise trip (same as the sibling
// preview tests).
import '@/routes/agent'

import { describe, expect, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useAutoModeStore } from '@/lib/test/doubles/auto-mode-store'

import { buildPreviewSystemPrompt, withPageContext } from './preview-prompt'

import type { LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'
import type { AgentDevice } from '@/lib/agent/devices/store'

const devices: Record<string, Partial<AgentDevice>> = {
  box: { label: 'Box 1', box: {} as AgentDevice['box'] },
  mac: { label: 'MacBook', platform: 'darwin' },
  linux: { label: 'Linux PC', platform: 'linux' },
  'linux-desktops': { label: 'Linux server', platform: 'linux' },
  'linux-screen': { label: 'Linux desktop', platform: 'linux' },
}

useAgentDeviceStore({
  getAgentDevice: async (_userId, deviceId) => (devices[deviceId] ?? null) as AgentDevice | null,
})

useAutoModeStore({
  turnFullAccess: async (conversationId) => conversationId === 'conv-full',
})

describe('buildPreviewSystemPrompt', () => {
  test('a Full Access conversation is never told to request approval', async () => {
    const prompt = await buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: 'team-1',
      sessionId: 'conv-full',
      locale: 'en',
    })

    expect(prompt).not.toContain('category `approval`')
    expect(prompt).not.toContain('## Approval before risky changes')
    expect(prompt).toContain('This conversation has Full Access')
  })

  test('routes architecture and Dashboards through native skills and risky changes through approval decisions', async () => {
    const prompt = await buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: 'team-1',
      sessionId: 'conv-1',
      locale: 'en',
    })

    expect(prompt).toContain('installed in `.claude/skills`')
    expect(prompt).toContain('call `request_user_decision` with category `approval`')
    expect(prompt).not.toContain('nuphos-plan')
    expect(prompt).toContain('native `nuphos-dashboards` skill FIRST')
    expect(prompt).toContain('canonical Nuphos REST APIs')
    expect(prompt).toContain('through its API script')
    expect(prompt).not.toContain('bound cost_dashboard_')
    expect(prompt).toContain('accepted by the ordinary `/teams/...` APIs')
    expect(prompt).toContain('canonical `_links`/resource paths')
    expect(prompt).not.toContain('skill_load')
  })

  // #4087: a running agent reloads when its system prompt changes, so where the person is as they
  // send leads that turn, and a turn woken without it keeps the same system prompt.
  test('the page, diagram and kubeconfig context lead the turn, not the system prompt', async () => {
    const lead = await withPageContext('Earlier note', {
      diagramId: 'diagram-1',
      kubeContext: 'prod',
    })

    expect(lead).toStartWith('Earlier note')
    expect(lead).toContain('native `architecture-diagram` skill FIRST')
    expect(lead).not.toContain('call the skill tool with "architecture-diagram"')
    expect(lead).toContain('kubeconfig context "prod"')
    expect(await withPageContext(undefined, {})).toBeUndefined()
    expect(await withPageContext(undefined, { provider: 'codex', diagramId: 'd' })).toContain(
      'Codex’s native `architecture-diagram` skill',
    )
  })

  test('carries the shared sandbox rules and no Codex-only section', async () => {
    const prompt = await buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: 'team-1',
      sessionId: 'conv-1',
      locale: 'en',
    })

    expect(prompt).toContain('## Tool memory budgets')
    expect(prompt).toContain('share the memory of one machine')
    // Managed runtime pods are gone (#7675), so no pod limit or env budget is promised.
    expect(prompt).not.toContain('Managed runtimes')
    expect(prompt).not.toContain('8 GiB')
    expect(prompt).not.toContain('GOMEMLIMIT')
    expect(prompt).toContain('## Credential handling')
    expect(prompt).toContain('`~/.aws/credentials`')
    // A throwaway checkout goes with the conversation's home when it is archived (#3939, #4988).
    expect(prompt).toContain('Make a throwaway clone or worktree for this conversation under `~`')
    expect(prompt).toContain(
      'Never `git clone` or `git worktree add` into `/tmp` or any other path outside `~`, into the working directory, or next to a repository in it (`../<name>`)',
    )
    expect(prompt).toContain(
      'Never run either through `local_exec` on the computer this conversation runs on',
    )
    expect(prompt).toContain('## Memory scope')
    expect(prompt).toContain('always pass `scope` explicitly')
    expect(prompt).not.toContain('## Workspace')
    expect(prompt).not.toContain('This is the Codex runtime')
  })

  test('warns every runtime that background monitors do not survive it', async () => {
    const prompt = await buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: 'team-1',
      sessionId: 'conv-1',
      locale: 'en',
    })

    expect(prompt).toContain('## Background monitoring')
    expect(prompt).toContain('Nothing you leave running inside this process survives it')
    expect(prompt).toContain('does not register a durable monitor or future wakeup')
    expect(prompt).not.toContain('pod restart')
    expect(prompt).not.toContain('AWS returning CREATING')
  })
})

test('Codex receives native skill paths and its runtime identity', async () => {
  const prompt = await buildPreviewSystemPrompt({
    provider: 'codex',
    userId: 'user-1',
    teamId: 'team-1',
    sessionId: 'conv-1',
    locale: 'en',
  })

  expect(prompt).toContain('running as Codex')
  expect(prompt).toContain('installed in `.agents/skills`')
  expect(prompt).toContain('nuphos-credentials')
  expect(prompt).toContain('## Approval before risky changes')
  expect(prompt).not.toContain('Claude Code')
  expect(prompt).toContain('## Workspace')
  expect(prompt).toContain('This is the Codex runtime')
  expect(prompt).toContain('## Tool memory budgets')
  expect(prompt).toContain('## Credential handling')
  expect(prompt).toContain('## Memory scope')
  expect(prompt).toContain('## Background monitoring')
})

test('keeps the assembled prompt well inside the runtime prompt budget', async () => {
  const prompt = await buildPreviewSystemPrompt({
    provider: 'codex',
    userId: 'user-1',
    teamId: 'team-1',
    sessionId: 'conv-1',
    locale: 'en',
  })

  expect(prompt.length).toBeLessThan(120_000)
})

describe.each(['claude-code', 'codex'] as const)('%s tooling description', (provider) => {
  const build = () =>
    buildPreviewSystemPrompt({
      provider,
      userId: 'user-1',
      teamId: 'team-1',
      sessionId: 'conv-1',
      locale: 'en',
    })

  test('omits cloud, Kubernetes, Zeabur, and cloud-IAM sections when no matching credentials are selected', async () => {
    const prompt = await build()

    expect(prompt).not.toContain('call `get_kubeconfig`')
    expect(prompt).not.toContain('## Connected cloud accounts (BYOC)')
    expect(prompt).not.toContain('## Nuphos ≠ Zeabur')
    expect(prompt).not.toContain('## Missing cloud permissions (AWS / GCP / Azure)')
    expect(prompt).not.toContain('NO setup step')
    expect(prompt).not.toContain('Never run a kubeconfig-loading script')
    expect(prompt).not.toContain('injected into KUBECONFIG')
    expect(prompt).not.toContain('pre-authenticated')
    expect(prompt).not.toContain('Skill registry (authoritative)')
    expect(prompt).not.toContain('classic Nuphos sandbox')
    expect(prompt).not.toContain('bash access')
    expect(prompt).not.toContain('Do NOT use the `zeabur` CLI')
  })
})

for (const provider of ['claude-code', 'codex'] as const) {
  test(`${provider} distinguishes provider login from Nuphos participants`, async () => {
    const prompt = await buildPreviewSystemPrompt({
      provider,
      userId: 'user-1',
      teamId: 'team-1',
      sessionId: 'conv-1',
      locale: 'en',
    })

    expect(prompt).toContain('Provider-supplied userEmail')
    expect(prompt).toContain('NOT the Nuphos participant')
    expect(prompt).toContain('sender.email, when present, is the sender’s Nuphos account email')
  })
}

test('a computer’s own agent is told it runs there, not in the team sandbox', async () => {
  const on = (deviceId: string) =>
    buildPreviewSystemPrompt({
      userId: 'user-1',
      teamId: 'team-1',
      sessionId: 'conv-1',
      locale: 'en',
      provider: 'codex',
      runtimeId: localRuntimeId({ userId: 'user-1', deviceId, provider: 'codex' }),
    })
  const box = await on('box')

  expect(box).toContain('running as Codex on Box 1, the computer this conversation runs on')
  expect(box).toContain('the `nuphos-desktop` tools for this computer’s desktop')
  expect(box).toContain(
    'a page or website the user asks to open, or "a browser", goes to local_browser, the Nuphos browser, shown to them with its show action',
  )
  expect(box).toContain(
    'use this desktop’s Web Browser launcher, with get_app_state and click and not the shell, only when they ask for this desktop',
  )
  expect(box).toContain("local_exec is for the user's other devices, only when they ask for one")
  expect(box).not.toContain('inside the team sandbox')
  // A sign-in only the user can do is handed to them on this desktop.
  expect(box).toContain('handed to them with a request_user_decision `computer` card')
  expect(box).toContain('ignore MACHINE.md’s notes')
  expect(box).not.toContain('no screen to hand over')
  // A computer with no screen to hand over says so, and points the agent at another selected
  // computer, which a `computer` card can name in `device` (#5593, #5610).
  const noScreen = 'this computer has no screen to hand over'
  const headless = await on('mac')

  expect(headless).toContain(noScreen)
  expect(headless).not.toContain('handed to them')
  expect(headless).not.toContain('card is refused here')
  expect(headless).toContain('another computer selected for this conversation')
  expect(headless).toContain('its deviceId in `device`')

  // What a host can hand over is what it reports (#5321), Box or not.
  const handsOver = { desktopOpen: true } as unknown as LocalRuntimeStatus

  for (const deviceId of ['mac', 'linux-desktops']) {
    await runtimePresenceStore().claim('user-1', deviceId, 'c1')
    await runtimePresenceStore().put('user-1', deviceId, {
      conn: 'c1',
      status: handsOver,
      seenAt: Date.now(),
    })
  }
  const mac = await on('mac')

  expect(mac).not.toContain('nuphos-desktop')
  // A Mac hands its own screen over too, so a sign-in reaches someone away from it (#5315).
  expect(mac).toContain(
    'goes on this computer’s screen (a page with local_browser show), handed to them with a request_user_decision `computer` card',
  )
  // A Linux computer with a desktop pool hands its session's desktop over, as a Box does.
  const pool = await on('linux-desktops')

  expect(pool).toContain('the `nuphos-desktop` tools for this computer’s desktop')
  expect(pool).toContain('handed to them with a request_user_decision `computer` card')
  expect(pool).not.toContain('MACHINE.md')
  expect(mac).not.toContain(noScreen)
  expect(pool).not.toContain(noScreen)
  // A Linux computer on X11 hands its own screen over as a Mac does, with no desktop of its own (#5321).
  await runtimePresenceStore().claim('user-1', 'linux-screen', 'c1')
  await runtimePresenceStore().put('user-1', 'linux-screen', {
    conn: 'c1',
    status: { desktopOpen: true, ownScreen: true } as unknown as LocalRuntimeStatus,
    seenAt: Date.now(),
  })
  const screen = await on('linux-screen')

  expect(screen).not.toContain('nuphos-desktop')
  expect(screen).toContain('goes on this computer’s screen (a page with local_browser show)')
  // A computer that cannot hand its screen over is not told to try.
  const linux = await on('linux')

  expect(linux).toContain(noScreen)
  expect(linux).not.toContain('handed to them')
  // A runtime that is not a computer's, or one gone from the registry, keeps the sandbox line.
  expect(await on('gone')).toContain('inside the team sandbox')
})
