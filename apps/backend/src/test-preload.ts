import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach } from 'bun:test'

import { configureTurnRunner } from '@/lib/agent/turn-runner'

// Global bun-test preload (bunfig.toml [test].preload) — runs before ANY test
// file or module is loaded, so env-derived singletons like @/config freeze
// with these values regardless of which test file happens to import them
// first. Per-file `*.test-env.ts` imports are too late for a full-suite run:
// another test file can pull in @/config before that file's first line
// executes, and the singleton then misses the env (this exact ordering broke
// the journal HMAC-fingerprint test in CI while passing in isolation).
//
// `??=` keeps any value provided by the real environment (e.g. CI secrets).
//
// ATLAS_SKILLS_* intentionally omitted here — enabling the store globally makes
// resolveSkillsDirectory sync S3 on every test import and races on the shared
// cache dir in CI. Skills E2E mocks skills-s3 and opts in locally.
// MEMORY_PROVIDER is pinned to its default (deleted, not ??=): a developer's
// .env must never change what the suite asserts.
delete process.env.MEMORY_PROVIDER
// A suite run inside a Nuphos runtime inherits that conversation's credentials.
// The skill scripts under test prefer them over what a test passes in, so they
// would call the real API with a real token. Nothing here may see them.
delete process.env.OPENAB_CREDENTIALS_DIR
delete process.env.NUPHOS_TOKEN
// One temp directory for the whole run, removed at the end.
const testTmp = mkdtempSync(join(tmpdir(), 't-'))

// eslint-disable-next-line sonarjs/publicly-writable-directories -- a mkdtemp directory only we can write
process.env.TMPDIR = testTmp
afterAll(() => {
  try {
    rmSync(testTmp, { recursive: true, force: true })
  } catch (error) {
    // Leftovers must not decide the test result.
    console.warn(`could not remove ${testTmp}: ${String(error)}`)
  }
})
process.env.MONGODB_URI ??= 'mongodb://unit-test:27017'
// config.admin.teamId has no default — unset denies admin access — so the admin
// route tests need one in place before @/config is imported.
process.env.ATLAS_ADMIN_TEAM_ID ??= '64b5f1c2e4b0a1d2c3e4f5a6'
process.env.JOURNAL_HMAC_KEY ??= 'unit-test-journal-hmac-key'
// Grafana token encryption round-trips through the real cipher in its tests.
process.env.GRAFANA_BYOK_ENCRYPTION_KEY ??= '00'.repeat(32)
// Signs/verifies MCP + Marketplace tokens via config.auth.jwtSecret. Must be
// set here (not in a per-file beforeAll) because config freezes on first import
// — see oauth/aws-marketplace tests, which round-trip against this value.
process.env.NUPHOS_JWT_SECRET ??= 'unit-test-jwt-secret' // On-prem relay. Same reason as the JWT secret: the enrolment route bakes these
// into the install manifest it returns, and config freezes on first import, so a
// per-file assignment would be too late in a full-suite run.
process.env.NUPHOS_RELAY_TOKEN_SECRET ??= 'unit-test-relay-token-secret-32b!!'
process.env.NUPHOS_RELAY_AGENT_ENDPOINT ??= 'relay.unit-test.invalid:8444'
process.env.NUPHOS_RELAY_PROXY_ENDPOINT ??= 'relay.unit-test.invalid:8443'
// Digest-shaped: the enrolment route refuses to render a manifest without an
// image, and a mutable tag here would make the tests disagree with the rule.
process.env.NUPHOS_RELAY_AGENT_IMAGE ??=
  'public.ecr.aws/unit-test/kube-relay-agent@sha256:0000000000000000000000000000000000000000000000000000000000000000'
// Registering a self-hosted runtime refuses to hand it an address it cannot
// reach, so the suite needs a public base for the same reason as the JWT
// secret: config freezes on first import.
process.env.NUPHOS_PUBLIC_BACKEND_URL ??= 'https://unit-test.invalid'

// Tests can use real operations without starting index-app. Resolve individual
// implementations lazily so preloading does not import routes or freeze config.
configureTurnRunner({
  runAgentForTrigger: async (...args) =>
    (await import('@/routes/agent/trigger-run')).runAgentForTrigger(...args),
  launchQueuedChatTurn: async (...args) =>
    (await import('@/routes/agent/session-queue-turn')).launchQueuedChatTurn(...args),
  admitChannelTurn: async (...args) =>
    (await import('@/routes/agent/run-registry')).admitChannelTurn(...args),
  claimAgentRunOrEnqueue: async (...args) =>
    (await import('@/routes/agent/claim-or-enqueue')).claimAgentRunOrEnqueue(...args),
  claimAgentRunForSession: async (...args) =>
    (await import('@/lib/agent/run-admission')).claimAgentRunForSession(...args),
  hasActiveAgentRunForSession: async (...args) =>
    (await import('@/lib/agent/run-admission')).hasActiveAgentRunForSession(...args),
})

// A trace write outlives the test that started it: with no database it retries,
// then logs `agent.trace.write_failed` into whichever suite is running by then.
// Imported lazily for the same reason as above.
afterEach(async () => {
  const { flushTraceWrites } = await import('@/lib/agent/trace-store/store')

  await flushTraceWrites()
})
