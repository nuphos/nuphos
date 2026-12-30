import { promises as fs } from 'node:fs'
import path from 'node:path'

import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'

import { getScopeCacheDir, SYNC_DEADLINE_MS, SYNC_WAIT_MS, syncScope } from './sync'

const scope = `teams/sync-deadline-${String(Date.now())}`
const saved = { ...config.skillsStore.s3 }
let names = ['keep', 'gone']
let etag = '1'
/** Which answer never ends: it keeps sending, so the client's idle timeout does not fire. */
let dripping: 'listing' | 'object' | undefined

function answer(body: string, drips: boolean): Response {
  if (!drips) return new Response(body)
  let timer: ReturnType<typeof setInterval>

  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(body.slice(0, 1))
        timer = setInterval(() => controller.enqueue(' '), 500)
      },
      cancel: () => clearInterval(timer),
    }),
  )
}

let server: ReturnType<typeof Bun.serve>
const realTimeout = AbortSignal.timeout.bind(AbortSignal)
// The real deadline, shortened to just past the point where a sync is logged.
const timeout = spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
  realTimeout(ms === SYNC_DEADLINE_MS ? SYNC_WAIT_MS + 200 : ms),
)

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      if (!new URL(request.url).searchParams.has('list-type')) {
        return answer('# skill', dripping === 'object')
      }
      const contents = names
        .map(
          (name) =>
            `<Contents><Key>${scope}/skills/${name}/SKILL.md</Key><ETag>"${etag}"</ETag><Size>7</Size></Contents>`,
        )
        .join('')

      return answer(
        `<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`,
        dripping === 'listing',
      )
    },
  })
  Object.assign(config.skillsStore.s3, {
    bucket: 'skills-bucket',
    accessKeyId: 'test',
    secretAccessKey: 'test',
    endpoint: server.url.origin,
  })
})

afterAll(async () => {
  timeout.mockRestore()
  Object.assign(config.skillsStore.s3, saved)
  await server.stop(true)
})

test.each(['listing', 'object'] as const)(
  'a sync stuck on a dripping %s is aborted and logged, and the next one starts afresh',
  async (stuck) => {
    const cached = (name: string) =>
      fs.readFile(path.join(getScopeCacheDir(scope), `skills/${name}/SKILL.md`), 'utf8')

    dripping = undefined
    names = ['keep', 'gone']
    etag = `${stuck}-1`
    await syncScope(scope)

    dripping = stuck
    etag = `${stuck}-2`
    const warn = spyOn(console, 'warn').mockImplementation(() => {})

    try {
      await expect(syncScope(scope)).rejects.toThrow()
      expect(warn.mock.calls.flat().join('\n')).toContain(`sync of ${scope} failed after`)
    } finally {
      warn.mockRestore()
    }
    expect(await cached('gone')).toBe('# skill')

    dripping = undefined
    names = ['keep']
    expect((await syncScope(scope)).deleted).toBe(1)
    await expect(cached('gone')).rejects.toThrow()
  },
  10_000,
)
