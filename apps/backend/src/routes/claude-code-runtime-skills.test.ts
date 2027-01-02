import { promises as fs } from 'node:fs'

import { describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'

import { config } from '@/config'
import * as db from '@/lib/agent/db'
import * as inject from '@/lib/agent/skill-store/inject'
import * as skillsS3 from '@/lib/agent/skill-store/skills-s3'
import { mintRuntimeSkillsToken } from '@/lib/claude-code-preview/runtime-skills-token'
import { errorHandler } from '@/lib/errors'
import { useDb } from '@/lib/test/doubles/db'

import { claudeCodeRuntimeSkills } from './claude-code-runtime-skills'

import type * as dbActual from '@/lib/db'

const alice = '64f1a2b3c4d5e6f7a8b9c0d2'
const bob = '64f1a2b3c4d5e6f7a8b9c0d3'
let conversations: Record<string, unknown>[] = []

useDb({
  db: () => ({
    collection: () => ({
      findOne: async ({ sessionId, userId, teamId }: Record<string, unknown>) =>
        conversations.find(
          (doc) => doc.sessionId === sessionId && doc.userId === userId && doc.teamId === teamId,
        ) ?? null,
    }),
  }),
})

const app = new Hono()

app.route('/skills', claudeCodeRuntimeSkills)
app.onError(errorHandler)

describe('Claude runtime skills route', () => {
  test('serves only the signed team and omits Claude Code reserved plan', async () => {
    const denied = await app.request('/skills/team-1', {
      headers: { Authorization: `Bearer ${mintRuntimeSkillsToken('team-2')}` },
    })

    expect(denied.status).toBe(401)

    const response = await app.request('/skills/team-1', {
      headers: { Authorization: `Bearer ${mintRuntimeSkillsToken('team-1')}` },
    })
    const bundle = (await response.json()) as {
      revision: string
      files: { path: string }[]
    }
    const paths = new Set(bundle.files.map((file) => file.path))

    expect(response.status).toBe(200)
    expect(bundle.revision).toHaveLength(64)
    expect(paths.has('architecture-diagram/SKILL.md')).toBe(true)
    expect(paths.has('nuphos-dashboards/SKILL.md')).toBe(false)
    expect(paths.has('nuphos-boards/SKILL.md')).toBe(true)
    expect(paths.has('nuphos-boards/scripts/boards-api.sh')).toBe(true)
    expect(paths.has('plan/SKILL.md')).toBe(false)
  })

  test('a runtime already holding the bundle gets 304, not the body', async () => {
    const headers = { Authorization: `Bearer ${mintRuntimeSkillsToken('team-1')}` }
    const first = await app.request('/skills/team-1', { headers })
    const etag = first.headers.get('ETag') ?? ''
    const again = await app.request('/skills/team-1', {
      headers: { ...headers, 'If-None-Match': etag },
    })

    expect(etag).not.toBe('')
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
  })

  test('a held bundle is confirmed without reading a skill file', async () => {
    const headers = { Authorization: `Bearer ${mintRuntimeSkillsToken('team-1')}` }
    const etag = (await app.request('/skills/team-1', { headers })).headers.get('ETag') ?? ''
    const reads = spyOn(inject, 'collectSkillFiles')

    try {
      const held = await app.request('/skills/team-1', {
        headers: { ...headers, 'If-None-Match': etag },
      })

      expect(held.status).toBe(304)
      expect(reads).not.toHaveBeenCalled()

      const stale = await app.request('/skills/team-1', {
        headers: { ...headers, 'If-None-Match': '"older"' },
      })

      expect(stale.status).toBe(200)
      expect(stale.headers.get('ETag')).toBe(etag)
      expect(((await stale.json()) as { revision: string }).revision).toBe(etag.slice(1, -1))
    } finally {
      reads.mockRestore()
    }
  })

  test('a pod that just synced the team confirms the bundle it served without reading it again', async () => {
    // A cold pod: nothing of this team is cached, so the first request syncs it from the store.
    const teamId = `team-cold-${String(Date.now())}`
    const store = {
      listUnderPrefix: (prefix: string) =>
        Promise.resolve(
          prefix.startsWith('teams/')
            ? [{ key: `${prefix}cold/SKILL.md`, etag: 'e1', size: 7, lastModified: new Date(0) }]
            : [],
        ),
      getObjectBody: () => Promise.resolve(Buffer.from('# cold\n')),
    } as unknown as skillsS3.SkillsS3Client
    const spies = [
      spyOn(skillsS3, 'isSkillsS3Configured').mockReturnValue(true),
      spyOn(skillsS3, 'getSkillsStore').mockReturnValue(store),
    ]
    const headers = { Authorization: `Bearer ${mintRuntimeSkillsToken(teamId)}` }

    try {
      const first = await app.request(`/skills/${teamId}`, { headers })
      const etag = first.headers.get('ETag') ?? ''
      const paths = ((await first.json()) as { files: { path: string }[] }).files.map((f) => f.path)

      expect(paths).toContain('cold/SKILL.md')
      const reads = spyOn(inject, 'collectSkillFiles')

      try {
        const held = await app.request(`/skills/${teamId}`, {
          headers: { ...headers, 'If-None-Match': etag },
        })

        expect(held.status).toBe(304)
        expect(reads).not.toHaveBeenCalled()
      } finally {
        reads.mockRestore()
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  test('confirming a held bundle asks about both scopes at once, on connections it keeps', async () => {
    // One entry per request the store received: the client port it came from.
    const ports: (number | undefined)[] = []
    let open = 0
    let mostOpen = 0
    const server = Bun.serve({
      port: 0,
      async fetch(request, self) {
        ports.push(self.requestIP(request)?.port)
        mostOpen = Math.max(mostOpen, ++open)
        await Bun.sleep(20)
        open--

        return new Response(
          '<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>',
        )
      },
    })
    const saved = { ...config.skillsStore.s3 }

    Object.assign(config.skillsStore.s3, {
      bucket: 'skills-bucket',
      accessKeyId: 'fake',
      secretAccessKey: 'fake',
      endpoint: `http://127.0.0.1:${String(server.port ?? 0)}`,
    })
    const teamId = `team-conn-${String(Date.now())}`
    const headers = { Authorization: `Bearer ${mintRuntimeSkillsToken(teamId)}` }

    try {
      const first = await app.request(`/skills/${teamId}`, { headers })
      const etag = first.headers.get('ETag') ?? ''
      const before = ports.length

      for (let prompt = 0; prompt < 3; prompt++) {
        const held = await app.request(`/skills/${teamId}`, {
          headers: { ...headers, 'If-None-Match': etag },
        })

        expect(held.status).toBe(304)
      }
      // Every answer still asks the store about both scopes, so a removed skill is seen at once.
      expect(ports.length - before).toBe(6)
      expect(mostOpen).toBe(2)
      expect(new Set(ports.slice(before)).size).toBe(2)
    } finally {
      Object.assign(config.skillsStore.s3, saved)
      await server.stop(true)
    }
  })

  test('a sync that hangs does not hold a request for a cached bundle', async () => {
    const teamId = `team-stall-${String(Date.now())}`
    let stalled = false
    const release = Promise.withResolvers<void>()
    const store = {
      listUnderPrefix: async (prefix: string) => {
        if (stalled) await release.promise

        return prefix.startsWith('teams/')
          ? [{ key: `${prefix}kept/SKILL.md`, etag: 'e1', size: 7, lastModified: new Date(0) }]
          : []
      },
      getObjectBody: () => Promise.resolve(Buffer.from('# kept\n')),
    } as unknown as skillsS3.SkillsS3Client
    const spies = [
      spyOn(skillsS3, 'isSkillsS3Configured').mockReturnValue(true),
      spyOn(skillsS3, 'getSkillsStore').mockReturnValue(store),
    ]
    const warnings = spyOn(console, 'warn')
    const headers = { Authorization: `Bearer ${mintRuntimeSkillsToken(teamId)}` }

    try {
      const etag = (await app.request(`/skills/${teamId}`, { headers })).headers.get('ETag') ?? ''

      stalled = true
      const started = Date.now()
      const held = await app.request(`/skills/${teamId}`, {
        headers: { ...headers, 'If-None-Match': etag },
      })

      expect(held.status).toBe(304)
      // Inside the 5s a runtime gives the request.
      expect(Date.now() - started).toBeLessThan(4_500)
      release.resolve()
      await Bun.sleep(50)
      expect(warnings.mock.calls.flat().join('\n')).toContain(`sync of teams/${teamId} took`)
    } finally {
      release.resolve()
      warnings.mockRestore()
      for (const spy of spies) spy.mockRestore()
    }
  }, 10_000)

  test('requests arriving after a skill changed share one read of the tree', async () => {
    const teamId = `team-shared-${String(Date.now())}`
    let etag = 'e1'
    const store = {
      listUnderPrefix: (prefix: string) =>
        Promise.resolve(
          prefix.startsWith('teams/')
            ? [{ key: `${prefix}shared/SKILL.md`, etag, size: 2, lastModified: new Date(0) }]
            : [],
        ),
      getObjectBody: () => Promise.resolve(Buffer.from(etag)),
    } as unknown as skillsS3.SkillsS3Client
    const spies: { mockRestore: () => void }[] = [
      spyOn(skillsS3, 'isSkillsS3Configured').mockReturnValue(true),
      spyOn(skillsS3, 'getSkillsStore').mockReturnValue(store),
    ]
    const headers = { Authorization: `Bearer ${mintRuntimeSkillsToken(teamId)}` }
    const fetchBundle = () => app.request(`/skills/${teamId}`, { headers })

    try {
      await fetchBundle()
      etag = 'e2'
      const reads = spyOn(inject, 'collectSkillFiles')
      const copies = spyOn(fs, 'cp')

      spies.push(reads, copies)
      const answers = await Promise.all([fetchBundle(), fetchBundle(), fetchBundle()])
      const bundles = await Promise.all(answers.map((answer) => answer.text()))

      expect(new Set(bundles).size).toBe(1)
      // Recursive calls pass a subdirectory; a read of a whole tree does not.
      expect(reads.mock.calls.filter(([, sub]) => !sub)).toHaveLength(1)
      expect(
        copies.mock.calls.filter(([source]) => String(source).endsWith('shared')),
      ).toHaveLength(1)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  test("a Bot's own skills load in its conversation and its own Tasks, and win over a personal one", async () => {
    const teamId = `team-bot-${String(Date.now())}`

    conversations = [
      { sessionId: 'bot-1', userId: alice, teamId, avatar: '' },
      { sessionId: 'task-1', userId: alice, teamId, parentSessionId: 'bot-1' },
      { sessionId: 'subtask-1', userId: alice, teamId, parentSessionId: 'task-1' },
      { sessionId: 'plain', userId: alice, teamId },
    ]
    const home = (user: string) => `teams/${teamId}/users/${user}/`
    const keys = [
      `${home(alice)}skills/own/SKILL.md`,
      `${home(alice)}skills/notes/SKILL.md`,
      `${home(alice)}skills/notes/old.md`,
      `${home(alice)}bots/bot-1/skills/notes/SKILL.md`,
    ]
    let open = 0
    let mostOpen = 0
    const store = {
      listUnderPrefix: async (prefix: string) => {
        mostOpen = Math.max(mostOpen, ++open)
        await Bun.sleep(5)
        open--

        return keys
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({ key, etag: key, size: 7, lastModified: new Date(0) }))
      },
      getObjectBody: (key: string) => Promise.resolve(Buffer.from(key)),
    } as unknown as skillsS3.SkillsS3Client
    // Watched, not replaced: the route asks the real lookup.
    const lookup = spyOn(db, 'botWithSkillsFor')
    const spies = [
      spyOn(skillsS3, 'isSkillsS3Configured').mockReturnValue(true),
      spyOn(skillsS3, 'getSkillsStore').mockReturnValue(store),
      lookup,
    ]
    const filesFor = async (user: string, conversationId?: string, query = '') => {
      const token = mintRuntimeSkillsToken(teamId, user, undefined, conversationId)
      const response = await app.request(`/skills/${teamId}?scope=personal${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const { files } = (await response.json()) as {
        files: { path: string; contentBase64: string }[]
      }

      return files.map((file) => Buffer.from(file.contentBase64, 'base64').toString())
    }
    const personal = [keys[1], keys[2], keys[0]] as string[]
    const withBot = [keys[3], keys[0]] as string[]

    try {
      expect(await filesFor(alice, 'bot-1')).toEqual(withBot)
      // The member's scope and the Bot's are listed at once.
      expect(mostOpen).toBe(2)
      expect(await filesFor(alice, 'task-1')).toEqual(withBot)
      expect(await filesFor(alice, 'subtask-1')).toEqual(personal)
      expect(await filesFor(alice, 'plain')).toEqual(personal)
      expect(await filesFor(bob, 'bot-1')).toEqual([])
      // A Bot or conversation named in the request changes nothing.
      expect(await filesFor(alice, 'plain', '&conversationId=bot-1&botSessionId=bot-1')).toEqual(
        personal,
      )
      // A credential from before conversations were signed in.
      lookup.mockClear()
      expect(await filesFor(alice)).toEqual(personal)
      expect(lookup).not.toHaveBeenCalled()
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  test('a skill added, updated or deleted reaches the next request', async () => {
    const teamId = `team-edit-${String(Date.now())}`
    const objects = new Map<string, { etag: string; body: string }>()
    const store = {
      listUnderPrefix: (prefix: string) =>
        Promise.resolve(
          prefix.startsWith('teams/')
            ? [...objects].map(([name, { etag, body }]) => ({
                key: `${prefix}${name}/SKILL.md`,
                etag,
                size: body.length,
                lastModified: new Date(0),
              }))
            : [],
        ),
      getObjectBody: (key: string) =>
        Promise.resolve(Buffer.from(objects.get(key.split('/').at(-2) ?? '')?.body ?? '')),
    } as unknown as skillsS3.SkillsS3Client
    const spies = [
      spyOn(skillsS3, 'isSkillsS3Configured').mockReturnValue(true),
      spyOn(skillsS3, 'getSkillsStore').mockReturnValue(store),
    ]
    const headers = { Authorization: `Bearer ${mintRuntimeSkillsToken(teamId)}` }
    const fetchSkill = async () => {
      const response = await app.request(`/skills/${teamId}`, { headers })
      const { files } = (await response.json()) as {
        files: { path: string; contentBase64: string }[]
      }
      const file = files.find((f) => f.path === 'edited/SKILL.md')

      return file && Buffer.from(file.contentBase64, 'base64').toString()
    }

    try {
      objects.set('other', { etag: 'o1', body: '# other\n' })
      expect(await fetchSkill()).toBeUndefined()

      objects.set('edited', { etag: 'e1', body: '# first\n' })
      expect(await fetchSkill()).toBe('# first\n')

      objects.set('edited', { etag: 'e2', body: '# second\n' })
      expect(await fetchSkill()).toBe('# second\n')

      objects.delete('edited')
      expect(await fetchSkill()).toBeUndefined()
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  test('personal scope answers only for the member the credential names', async () => {
    const userId = '64f1a2b3c4d5e6f7a8b9c0d2'
    const personal = await app.request('/skills/team-1?scope=personal', {
      headers: { Authorization: `Bearer ${mintRuntimeSkillsToken('team-1', userId)}` },
    })
    const anonymous = await app.request('/skills/team-1?scope=personal', {
      headers: { Authorization: `Bearer ${mintRuntimeSkillsToken('team-1')}` },
    })

    // No store in the suite, so the member simply has none: never the team bundle.
    expect(await personal.json()).toMatchObject({ scope: 'personal', files: [] })
    expect(await anonymous.json()).toEqual({ scope: 'personal', revision: 'none', files: [] })
  })

  test('a request answered during a slow download gets the cached version whole', async () => {
    const teamId = `team-slow-${String(Date.now())}`
    const userId = '64f1a2b3c4d5e6f7a8b9c0d4'
    let version = 'v1'
    const release = Promise.withResolvers<void>()
    const store = {
      listUnderPrefix: (prefix: string) =>
        Promise.resolve(
          ['SKILL.md', 'scripts/run.sh'].map((file) => ({
            key: `${prefix}mine/${file}`,
            etag: version,
            size: 2,
            lastModified: new Date(0),
          })),
        ),
      getObjectBody: async (key: string) => {
        const body = Buffer.from(version)

        if (version === 'v2' && key.endsWith('run.sh')) await release.promise

        return body
      },
    } as unknown as skillsS3.SkillsS3Client
    const spies = [
      spyOn(skillsS3, 'isSkillsS3Configured').mockReturnValue(true),
      spyOn(skillsS3, 'getSkillsStore').mockReturnValue(store),
    ]
    const headers = { Authorization: `Bearer ${mintRuntimeSkillsToken(teamId, userId)}` }
    const contents = async () => {
      const response = await app.request(`/skills/${teamId}?scope=personal`, { headers })
      const { files } = (await response.json()) as { files: { contentBase64: string }[] }

      return files.map((file) => Buffer.from(file.contentBase64, 'base64').toString())
    }

    try {
      expect(await contents()).toEqual(['v1', 'v1'])
      version = 'v2'
      expect(await contents()).toEqual(['v1', 'v1'])
      release.resolve()
      await Bun.sleep(50)
      expect(await contents()).toEqual(['v2', 'v2'])
    } finally {
      release.resolve()
      for (const spy of spies) spy.mockRestore()
    }
  }, 10_000)
})
