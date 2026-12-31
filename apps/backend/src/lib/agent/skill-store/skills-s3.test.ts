import { createServer } from 'node:net'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'

import { SkillsS3Client, isSkillsS3Configured } from './skills-s3'

import type { AddressInfo, Socket } from 'node:net'

const saved = { ...config.skillsStore.s3 }

beforeEach(() => {
  Object.assign(config.skillsStore.s3, saved, {
    bucket: 'skills-bucket',
    accessKeyId: undefined,
    secretAccessKey: undefined,
  })
})

afterEach(() => {
  Object.assign(config.skillsStore.s3, saved)
})

describe('skills store configuration', () => {
  test('a bucket alone configures the store, so a workload role can sign', () => {
    expect(isSkillsS3Configured()).toBe(true)
    expect(SkillsS3Client.fromConfig().bucket).toBe('skills-bucket')
  })

  test('static keys still configure the store', () => {
    Object.assign(config.skillsStore.s3, { accessKeyId: 'AKIA...', secretAccessKey: 'secret' })

    expect(isSkillsS3Configured()).toBe(true)
    expect(SkillsS3Client.fromConfig().bucket).toBe('skills-bucket')
  })

  test('one key without the other stays unconfigured instead of falling back to a role', () => {
    config.skillsStore.s3.accessKeyId = 'AKIA...'

    expect(isSkillsS3Configured()).toBe(false)
    expect(() => SkillsS3Client.fromConfig()).toThrow(
      'Skills store has only one of ATLAS_SKILLS_S3_ACCESS_KEY_ID and ATLAS_SKILLS_S3_SECRET_ACCESS_KEY',
    )
  })

  test('without a bucket the store stays unconfigured', () => {
    config.skillsStore.s3.bucket = undefined

    expect(isSkillsS3Configured()).toBe(false)
    expect(() => SkillsS3Client.fromConfig()).toThrow('ATLAS_SKILLS_BUCKET')
  })
})

describe('skills store credentials', () => {
  // Records what the store sends when only the SDK's default credential chain has credentials.
  const seen: { method: string; path: string; query: string; authorization: string | null }[] = []
  let server: ReturnType<typeof Bun.serve>
  let savedEnv: {
    accessKeyId: string | undefined
    secretAccessKey: string | undefined
    noProxy: string | undefined
  }

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)

        seen.push({
          method: request.method,
          path: url.pathname,
          query: url.search,
          authorization: request.headers.get('authorization'),
        })

        if (url.searchParams.has('list-type')) {
          const xml =
            '<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>' +
            '<Contents><Key>teams/t/skills/x/SKILL.md</Key>' +
            '<ETag>&quot;etag-1&quot;</ETag><Size>5</Size></Contents></ListBucketResult>'

          return new Response(xml, { status: 200 })
        }
        if (request.method === 'GET') {
          return new Response('hello', { status: 200, headers: { ETag: '"etag-1"' } })
        }

        return new Response('', { status: 200, headers: { ETag: '"etag-1"' } })
      },
    })
    // The default chain's environment provider. ATLAS_SKILLS_S3_* stay unset.
    savedEnv = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      noProxy: process.env.NO_PROXY,
    }
    process.env.AWS_ACCESS_KEY_ID = 'default-chain-key'
    process.env.AWS_SECRET_ACCESS_KEY = 'default-chain-secret'
    process.env.NO_PROXY = '127.0.0.1,localhost'
  })

  afterAll(async () => {
    if (savedEnv.accessKeyId === undefined) delete process.env.AWS_ACCESS_KEY_ID
    else process.env.AWS_ACCESS_KEY_ID = savedEnv.accessKeyId
    if (savedEnv.secretAccessKey === undefined) delete process.env.AWS_SECRET_ACCESS_KEY
    else process.env.AWS_SECRET_ACCESS_KEY = savedEnv.secretAccessKey
    if (savedEnv.noProxy === undefined) delete process.env.NO_PROXY
    else process.env.NO_PROXY = savedEnv.noProxy

    await server.stop(true)
  })

  test('without keys every request is signed by the default chain', async () => {
    Object.assign(config.skillsStore.s3, {
      bucket: 'nuphos-skills',
      region: 'us-east-1',
      endpoint: `http://127.0.0.1:${String(server.port ?? 0)}`,
    })
    const store = SkillsS3Client.fromConfig()

    await store.putObject('teams/t/skills/x/SKILL.md', Buffer.from('hello'))
    const listed = await store.listUnderPrefix('teams/t/skills/')
    const body = await store.getObjectBody('teams/t/skills/x/SKILL.md')

    expect(listed.map((object) => object.key)).toEqual(['teams/t/skills/x/SKILL.md'])
    expect(body.toString()).toBe('hello')
    expect(seen.map((request) => `${request.method} ${request.path}${request.query}`)).toEqual([
      'PUT /nuphos-skills/teams/t/skills/x/SKILL.md?x-id=PutObject',
      'GET /nuphos-skills/?list-type=2&prefix=teams%2Ft%2Fskills%2F',
      'GET /nuphos-skills/teams/t/skills/x/SKILL.md?x-id=GetObject',
    ])
    for (const request of seen) {
      expect(request.authorization).toContain('Credential=default-chain-key/')
    }
  })
})

test('a storage server that never answers fails the request', async () => {
  const sockets: Socket[] = []
  const silent = createServer((socket) => sockets.push(socket))

  await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done))
  // One attempt, so the test waits for one time limit and not three.
  const attempts = process.env.AWS_MAX_ATTEMPTS

  process.env.AWS_MAX_ATTEMPTS = '1'
  try {
    Object.assign(config.skillsStore.s3, {
      accessKeyId: 'fake',
      secretAccessKey: 'fake',
      endpoint: `http://127.0.0.1:${String((silent.address() as AddressInfo).port)}`,
    })
    const listed = SkillsS3Client.fromConfig().listUnderPrefix('teams/t/skills/')

    expect(await listed.catch((error: unknown) => (error as Error).name)).toBe('TimeoutError')
  } finally {
    if (attempts === undefined) delete process.env.AWS_MAX_ATTEMPTS
    else process.env.AWS_MAX_ATTEMPTS = attempts
    for (const socket of sockets) socket.destroy()
    silent.close()
  }
}, 10_000)

test('an abort signal ends a read that is still receiving data', async () => {
  // Sends a byte often enough that the idle time limit never applies.
  const trickle = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(
        new ReadableStream({
          async pull(controller) {
            controller.enqueue(new TextEncoder().encode(' '))
            await Bun.sleep(100)
          },
        }),
      ),
  })

  try {
    Object.assign(config.skillsStore.s3, {
      accessKeyId: 'fake',
      secretAccessKey: 'fake',
      endpoint: `http://127.0.0.1:${String(trickle.port ?? 0)}`,
    })
    const store = SkillsS3Client.fromConfig()
    const reads = [
      store.listUnderPrefix('teams/t/skills/', AbortSignal.timeout(500)),
      store.getObjectBody('teams/t/skills/x/SKILL.md', { signal: AbortSignal.timeout(500) }),
    ]

    expect((await Promise.allSettled(reads)).map((read) => read.status)).toEqual([
      'rejected',
      'rejected',
    ])
  } finally {
    await trickle.stop(true)
  }
})

test('an abort signal ends a read still looking up credentials, and the next looks again', async () => {
  let lookups = 0
  // The default chain's container endpoint. The first answer starts and never ends.
  const store = Bun.serve({
    port: 0,
    fetch(request) {
      if (!new URL(request.url).pathname.startsWith('/credentials')) {
        return new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>')
      }
      lookups += 1
      if (lookups === 1) {
        return new Response(
          new ReadableStream({ start: (body) => body.enqueue(new TextEncoder().encode('{')) }),
        )
      }

      return Response.json({
        AccessKeyId: 'role-key',
        SecretAccessKey: 'role-secret',
        Token: 'role-token',
        Expiration: new Date(Date.now() + 3_600_000).toISOString(),
      })
    },
  })
  const url = `http://127.0.0.1:${String(store.port ?? 0)}`
  // Leaves the container endpoint as the chain's only source.
  const env = {
    AWS_ACCESS_KEY_ID: undefined,
    AWS_SECRET_ACCESS_KEY: undefined,
    AWS_PROFILE: undefined,
    AWS_WEB_IDENTITY_TOKEN_FILE: undefined,
    AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: undefined,
    AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
    AWS_CONFIG_FILE: '/dev/null',
    AWS_CONTAINER_CREDENTIALS_FULL_URI: `${url}/credentials`,
    NO_PROXY: '127.0.0.1,localhost',
  }
  const before = Object.keys(env).map((name) => [name, process.env[name]] as const)
  const setEnv = (entries: (readonly [string, string | undefined])[]) => {
    for (const [name, value] of entries) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }

  setEnv(Object.entries(env))
  try {
    Object.assign(config.skillsStore.s3, { region: 'us-east-1', endpoint: url })
    const list = () =>
      SkillsS3Client.fromConfig().listUnderPrefix('teams/t/skills/', AbortSignal.timeout(2_000))

    expect(await list().catch((error: unknown) => (error as Error).name)).toBe('TimeoutError')
    expect(await list()).toEqual([])
    expect(lookups).toBe(2)
  } finally {
    setEnv(before)
    await store.stop(true)
  }
}, 10_000)

test('a conditional write answered late is not retried into a false conflict', async () => {
  let etag = 'etag-1'
  let puts = 0
  // Applies the write at once, then takes longer than the read limit to say so.
  const slow = Bun.serve({
    port: 0,
    async fetch(request) {
      puts += 1
      if (request.headers.get('if-match') !== `"${etag}"`) {
        return new Response('<Error><Code>PreconditionFailed</Code></Error>', { status: 412 })
      }
      etag = 'etag-2'
      await Bun.sleep(6_000)

      return new Response('', { headers: { ETag: `"${etag}"` } })
    },
  })

  try {
    Object.assign(config.skillsStore.s3, {
      accessKeyId: 'fake',
      secretAccessKey: 'fake',
      endpoint: `http://127.0.0.1:${String(slow.port ?? 0)}`,
    })
    const written = SkillsS3Client.fromConfig().putObject(
      'teams/t/skills/x/SKILL.md',
      Buffer.from('new'),
      null,
      { ifMatch: 'etag-1' },
    )

    expect(await written).toBe('etag-2')
    expect(puts).toBe(1)
  } finally {
    await slow.stop(true)
  }
}, 30_000)
