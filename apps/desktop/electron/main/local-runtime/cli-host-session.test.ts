import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LOCAL_AGENT_PROVIDERS } from './agent-cli.ts'
import { cliSessionToken, hostOwner, watchRefreshTargets } from './cli-host-session.ts'

import type { LocalAgentProvider } from './agent-cli.ts'
import type { LocalAgentState, LocalRuntimeState } from './controller-types.ts'

const launch = { token: 'nup_launch', keychainAccount: 'u1@https://api.nuphos.ai' }

test('a device-login token in cli.yaml is the session, though it is not a JWT', () => {
  assert.equal(cliSessionToken({ token: 'nup_saved' }, launch), 'nup_saved')
})

test('the launch token is the session while cli.yaml names its keychain item', () => {
  assert.equal(cliSessionToken({ keychainAccount: launch.keychainAccount }, launch), 'nup_launch')
  // Signed out, or signed in as someone else since: not any more.
  assert.equal(cliSessionToken({}, launch), null)
  assert.equal(cliSessionToken({ keychainAccount: 'u2@https://api.nuphos.ai' }, launch), null)
  assert.equal(cliSessionToken(null, launch), null)
})

test('the owner comes from /auth/me, and an agent token is refused', () => {
  assert.deepEqual(hostOwner({ id: 'u1', cliToken: { kind: 'personal' } }), { userId: 'u1' })
  assert.deepEqual(hostOwner({ id: 'u1' }), { userId: 'u1' })
  assert.match(
    (hostOwner({ id: 'u1', cliToken: { kind: 'agent' } }) as { error: string }).error,
    /agent token/,
  )
  assert.match((hostOwner(null) as { error: string }).error, /Not signed in/)
})

function runtimeState(
  overrides: Partial<Record<LocalAgentProvider, Partial<LocalAgentState>>> = {},
  instances: LocalRuntimeState['instances'] = [],
): Pick<LocalRuntimeState, 'agents' | 'instances'> {
  const agents = Object.fromEntries(
    LOCAL_AGENT_PROVIDERS.map((provider) => [
      provider,
      {
        available: true,
        adopted: true,
        online: false,
        cli: { installed: false },
        ...overrides[provider],
      },
    ]),
  ) as LocalRuntimeState['agents']

  return { agents, instances }
}

test('watchRefreshTargets re-probes outdated or probe-failed CLIs and instances, never absent CLIs', () => {
  const outdated = {
    installed: false as const,
    error:
      'Codex 0.120.0 is too old to run here. Update Codex to 0.155.0 or newer, then try again.',
  }

  // Absent CLIs (installed: false with no error) are skipped so hosts without optional CLIs stay quiet.
  assert.deepEqual(watchRefreshTargets(runtimeState()), { providers: [], instanceIds: [] })

  // Adopted provider whose CLI failed the version/health probe is re-probed even though offline.
  assert.deepEqual(watchRefreshTargets(runtimeState({ codex: { cli: outdated } })), {
    providers: ['codex'],
    instanceIds: [],
  })

  // Unadopted or unavailable provider with a probe error is ignored.
  assert.deepEqual(
    watchRefreshTargets(runtimeState({ codex: { adopted: false, cli: outdated } })),
    { providers: [], instanceIds: [] },
  )
  assert.deepEqual(
    watchRefreshTargets(runtimeState({ codex: { available: false, cli: outdated } })),
    { providers: [], instanceIds: [] },
  )

  // Signed-out installed providers keep their existing watch behavior.
  assert.deepEqual(
    watchRefreshTargets(
      runtimeState({
        codex: { online: true, cli: { installed: true, path: '/bin/codex', loggedIn: false } },
      }),
    ),
    { providers: ['codex'], instanceIds: [] },
  )

  // Added instances use the same predicate and return only the affected instance IDs.
  const baseInstance = {
    instanceId: '11111111-1111-1111-1111-111111111111',
    provider: 'codex' as const,
    label: 'Codex Team',
    state: 'ready' as const,
    available: true,
    adopted: true,
    online: false,
    workspace: null,
  }
  const healthyInstance = {
    ...baseInstance,
    instanceId: '22222222-2222-2222-2222-222222222222',
    label: 'Codex Healthy',
    online: true,
    cli: { installed: true as const, path: '/bin/codex', loggedIn: true },
  }

  assert.deepEqual(
    watchRefreshTargets(runtimeState({}, [{ ...baseInstance, cli: outdated }, healthyInstance])),
    { providers: [], instanceIds: [baseInstance.instanceId] },
  )
  assert.deepEqual(
    watchRefreshTargets(
      runtimeState({}, [
        {
          ...baseInstance,
          online: true,
          cli: { installed: true, path: '/bin/codex', loggedIn: false },
        },
        healthyInstance,
      ]),
    ),
    { providers: [], instanceIds: [baseInstance.instanceId] },
  )
  assert.deepEqual(
    watchRefreshTargets(
      runtimeState({}, [{ ...baseInstance, cli: { installed: false } }, healthyInstance]),
    ),
    { providers: [], instanceIds: [] },
  )
})

test('watchRefreshTargets re-probes agents and instances that leave the host provider unused', () => {
  const signedIn = { installed: true as const, path: '/bin/claude', loggedIn: true }
  const added = { instanceId: 'own-key', provider: 'claude-code', online: true, cli: signedIn }
  const state = runtimeState({ 'claude-code': { online: true, cli: signedIn } }, [
    { ...added, available: true, adopted: true } as NonNullable<
      LocalRuntimeState['instances']
    >[number],
  ])
  const claudeOnly = { ANTHROPIC_API_KEY: 'host-key' }

  assert.deepEqual(watchRefreshTargets(state, claudeOnly), {
    providers: ['claude-code'],
    instanceIds: ['own-key'],
  })
  // Without a host provider, or once the agent uses it, there is nothing to watch.
  assert.deepEqual(watchRefreshTargets(state), { providers: [], instanceIds: [] })
  state.agents['claude-code'].cli = { ...signedIn, customProvider: 'Anthropic API' }
  state.instances![0]!.cli = { ...signedIn, customProvider: 'Anthropic API' }
  assert.deepEqual(watchRefreshTargets(state, claudeOnly), { providers: [], instanceIds: [] })
})
