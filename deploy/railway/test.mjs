import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { createRailwayContext, project } from 'railway/iac'
import dataTemplate from './.railway/railway.ts'
import runtimeTemplate from './.railway/runtime.ts'

Object.assign(process.env, {
  API_DOMAIN: 'api.example.com',
  STORAGE_DOMAIN: 'storage.example.com',
  MONGO_PASSWORD: 'test-password@with:reserved/characters',
  STORAGE_SECRET: 'test-storage',
  JWT_SECRET: 'test-jwt',
  RESEND_API_KEY: 're_test',
  NUPHOS_EMAIL_FROM: 'test@example.com',
  NUPHOS_API_URL: 'https://api.example.com',
  NUPHOS_JOIN_TOKEN: 'nbj_test',
})
const context = createRailwayContext({ environment: 'production' })

test('data project keeps Mongo private, persistent, authenticated and Redis-free', async () => {
  const result = await dataTemplate(context, project)
  const services = result.resources.filter((r) => r.type === 'service')
  assert.deepEqual(
    services.map((r) => r.name),
    ['mongo', 'storage', 'backend'],
  )
  const [mongo, storage, backend] = services
  assert.equal(mongo.variables.MONGO_INITDB_ROOT_PASSWORD.value, process.env.MONGO_PASSWORD)
  assert.equal(mongo.volumeAttachments['mongo-data'].mountPath, '/data')
  assert.equal(mongo.networking, undefined)
  // No Redis: neither of the two settings that turn it on is set.
  assert.equal(backend.variables.ATLAS_REDIS_URL, undefined)
  assert.equal(backend.variables.ATLAS_REDIS_SENTINELS, undefined)
  assert.match(
    backend.variables.MONGODB_URI.value,
    /test-password%40with%3Areserved%2Fcharacters@\$\{\{mongo.RAILWAY_PRIVATE_DOMAIN\}\}/,
  )
  for (const service of [mongo, storage]) {
    const checked = spawnSync('/bin/sh', ['-n', '-c', service.deploy.startCommand], {
      encoding: 'utf8',
    })
    assert.equal(checked.status, 0, checked.stderr)
  }
  assert.match(mongo.deploy.startCommand, /--ipv6/)
  assert.equal(mongo.variables.NUPHOS_MONGO_HOST.value, 'localhost')
  assert.equal(storage.variables.RAILWAY_RUN_UID.value, '0')
  for (const service of services) {
    assert.deepEqual(service.deploy.multiRegionConfig, { 'us-west2': { numReplicas: 1 } })
    for (const attachment of Object.values(service.volumeAttachments ?? {})) {
      assert.equal(attachment.volumeConfig.region, 'us-west2')
    }
  }
})

test('runtime is a separate project that joins with a token, with only a home volume', async () => {
  const result = await runtimeTemplate(context, project)
  assert.equal(result.name, 'nuphos-runtime')
  const [runtime] = result.resources
  assert.deepEqual(Object.keys(runtime.variables).sort(), [
    'NUPHOS_API_URL',
    'NUPHOS_JOIN_TOKEN',
    'OPENAB_STREAM_EDIT_INTERVAL_MS',
  ])
  assert.deepEqual(
    Object.values(runtime.volumeAttachments).map((v) => v.mountPath),
    ['/home/node'],
  )
  assert.equal(result.resources.filter((r) => r.type === 'service').length, 1)
  assert.equal(runtime.networking, undefined)
  assert.deepEqual(runtime.build, { builder: 'DOCKERFILE', dockerfilePath: 'Dockerfile' })
  assert.deepEqual(runtime.deploy.multiRegionConfig, { 'us-west2': { numReplicas: 1 } })
  assert.equal(runtime.volumeAttachments['runtime-home'].volumeConfig.region, 'us-west2')
})

test('missing deployment inputs fail before contacting Railway', async () => {
  const saved = process.env.JWT_SECRET
  delete process.env.JWT_SECRET
  assert.throws(() => dataTemplate(context, project), /JWT_SECRET/)
  process.env.JWT_SECRET = saved
})

test('the backend gets the Resend key', async () => {
  const { variables } = (await dataTemplate(context, project)).resources.find(
    (r) => r.name === 'backend',
  )
  assert.equal(variables.RESEND_API_KEY.value, 're_test')
})

test('without a Resend key the backend runs with email sign-in off', async () => {
  const saved = process.env.RESEND_API_KEY
  delete process.env.RESEND_API_KEY
  const { variables } = (await dataTemplate(context, project)).resources.find(
    (r) => r.name === 'backend',
  )
  process.env.RESEND_API_KEY = saved
  assert.equal(variables.RESEND_API_KEY, undefined)
  assert.equal(variables.NUPHOS_EMAIL_FROM, undefined)
})

test('the backend gets the admin team only when it is set', async () => {
  const backend = async () =>
    (await dataTemplate(context, project)).resources.find((r) => r.name === 'backend').variables
  assert.equal((await backend()).ATLAS_ADMIN_TEAM_ID, undefined)
  process.env.ATLAS_ADMIN_TEAM_ID = '64b5f1c2e4b0a1d2c3e4f5a6'
  try {
    assert.equal((await backend()).ATLAS_ADMIN_TEAM_ID.value, '64b5f1c2e4b0a1d2c3e4f5a6')
  } finally {
    delete process.env.ATLAS_ADMIN_TEAM_ID
  }
})

test('the backend gets the entitlements service only when it is set', async () => {
  const backend = async () =>
    (await dataTemplate(context, project)).resources.find((r) => r.name === 'backend').variables
  assert.equal((await backend()).NUPHOS_ENTITLEMENTS_URL, undefined)
  process.env.NUPHOS_ENTITLEMENTS_URL = 'https://entitlements.example.com'
  try {
    assert.equal(
      (await backend()).NUPHOS_ENTITLEMENTS_URL.value,
      'https://entitlements.example.com',
    )
  } finally {
    delete process.env.NUPHOS_ENTITLEMENTS_URL
  }
})

test('the backend gets the WebRTC settings only when they are set', async () => {
  const names = [
    'WEBRTC_STUN_URLS',
    'WEBRTC_TURN_URLS',
    'WEBRTC_TURN_SECRET',
    'WEBRTC_TURN_TTL_SECONDS',
  ]
  const backend = async () =>
    (await dataTemplate(context, project)).resources.find((r) => r.name === 'backend').variables
  for (const name of names) assert.equal((await backend())[name], undefined)
  Object.assign(process.env, {
    WEBRTC_STUN_URLS: 'stun:turn.example.com:3478',
    WEBRTC_TURN_URLS: 'turn:turn.example.com:3478?transport=udp',
    WEBRTC_TURN_SECRET: 'test-turn',
    WEBRTC_TURN_TTL_SECONDS: '600',
  })
  try {
    const variables = await backend()
    for (const name of names) assert.equal(variables[name].value, process.env[name])
  } finally {
    for (const name of names) delete process.env[name]
  }
})

test('the backend gets the Claude Code compaction window only when it is set', async () => {
  const backend = async () =>
    (await dataTemplate(context, project)).resources.find((r) => r.name === 'backend').variables
  assert.equal((await backend()).CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined)
  process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '400000'
  try {
    assert.equal((await backend()).CLAUDE_CODE_AUTO_COMPACT_WINDOW.value, '400000')
  } finally {
    delete process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
  }
})
