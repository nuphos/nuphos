import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'

import { SkillsS3Client, isSkillsS3Configured } from './skills-s3'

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
  let noProxy: string | undefined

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
    process.env.AWS_ACCESS_KEY_ID = 'default-chain-key'
    process.env.AWS_SECRET_ACCESS_KEY = 'default-chain-secret'
    noProxy = process.env.NO_PROXY
    process.env.NO_PROXY = '127.0.0.1,localhost'
  })

  afterAll(async () => {
    delete process.env.AWS_ACCESS_KEY_ID
    delete process.env.AWS_SECRET_ACCESS_KEY
    if (noProxy === undefined) delete process.env.NO_PROXY
    else process.env.NO_PROXY = noProxy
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
