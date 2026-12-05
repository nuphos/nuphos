import { createHash } from 'node:crypto'
import { mkdtempSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'

import { PreconditionFailedError } from '@/lib/agent/skill-store/write-condition'
import { byCodeUnit } from '@/lib/agent/sort-order'
import { AppError } from '@/lib/errors'
import * as identity from '@/lib/identity'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useSkillStoreMetadata } from '@/lib/test/doubles/skill-store-metadata'
import { useSkillStoreService } from '@/lib/test/doubles/skill-store-service'
import { useSkillStoreSync } from '@/lib/test/doubles/skill-store-sync'

import type { NuphosTeamRole } from '@/lib/identity'

const e2eCacheRoot = mkdtempSync(path.join(tmpdir(), 'e2e-skills-test-'))

const TEAM_ID = '64f1a2b3c4d5e6f7a8b9c0d1'
const EDITOR_USER = 'editor-user-1'
const VIEWER_USER = 'viewer-user-1'
const OWNER_USER = '64f1a2b3c4d5e6f7a8b9c0aa'
const GUEST_USER = '64f1a2b3c4d5e6f7a8b9c0bb'
const PERSONAL_SCOPE = `teams/${TEAM_ID}/users/${OWNER_USER}`

type StoredS3Object = {
  body: Buffer
  etag: string
  contentType: string | null
  lastModified: Date
}

const s3Store = new Map<string, StoredS3Object>()
const mutationResults = new Map<string, { status: 'applied'; changedKeys: string[] }>()

function etagFor(body: Buffer): string {
  return createHash('sha256').update(body).digest('hex')
}

const fakeS3Client = {
  bucket: 'e2e-skills-bucket',
  async listCommonPrefixes(): Promise<string[]> {
    return []
  },
  async listUnderPrefix(prefix: string) {
    const objects = []

    for (const [key, obj] of s3Store) {
      if (key.startsWith(prefix)) {
        objects.push({
          key,
          etag: obj.etag,
          size: obj.body.byteLength,
          lastModified: obj.lastModified,
        })
      }
    }

    return objects.sort((a, b) => a.key.localeCompare(b.key))
  },
  async getObjectBody(key: string): Promise<Buffer> {
    const obj = s3Store.get(key)

    if (!obj) {
      throw new AppError(404, 'skill_object_not_found', `S3 object not found: ${key}`)
    }

    return obj.body
  },
  async headObject(key: string) {
    const obj = s3Store.get(key)

    if (!obj) return null

    return {
      size: obj.body.byteLength,
      etag: obj.etag,
      contentType: obj.contentType,
      lastModified: obj.lastModified,
    }
  },
  async putObject(
    key: string,
    body: Buffer,
    contentType?: string | null,
    condition?: { ifMatch: string } | { ifNoneMatch: '*' },
  ): Promise<string> {
    const current = s3Store.get(key)?.etag

    // S3 answers 412 to a failed condition; the real client turns that into this error.
    if (condition && ('ifMatch' in condition ? current !== condition.ifMatch : current))
      throw new PreconditionFailedError(key)
    const etag = etagFor(body)

    s3Store.set(key, {
      body,
      etag,
      contentType: contentType ?? null,
      lastModified: new Date(),
    })

    return etag
  },
  async deleteObject(key: string): Promise<void> {
    s3Store.delete(key)
  },
  async presignDownload(key: string): Promise<string> {
    return `https://e2e-skills.test/${encodeURIComponent(key)}`
  },
}

let membershipRole: NuphosTeamRole | null = 'EDITOR'

useIdentity({
  getTeamMembership: async (_userId: string, _teamId: string) => {
    if (!membershipRole) return null

    return {
      role: membershipRole,
      team: { id: TEAM_ID, name: 'E2E Team' },
    }
  },
})

// Match the relative specifiers used by the production modules. Bun 1.3.14
// keeps module mocks in the process-wide cache and does not consistently
// coalesce a tsconfig alias with a relative import during a full-suite run.
await mock.module('./skill-store/skills-s3', () => ({
  SkillsS3Client: {
    fromConfig: () => fakeS3Client,
  },
  getSkillsStore: () => fakeS3Client,
  isSkillsS3Configured: () => true,
}))

useSkillStoreMetadata({
  listSkillRecords: async () => [],
  getSkillRecord: async () => null,
  listSkillMutationEvents: async () => [],
  skillMetadataRepository: () => ({
    getResult: async (mutationId: string) => mutationResults.get(mutationId) ?? null,
    begin: async () => undefined,
    complete: async (input: { mutationId: string; changedKeys: string[] }) => {
      mutationResults.set(input.mutationId, {
        status: 'applied',
        changedKeys: input.changedKeys,
      })

      return undefined
    },
    fail: async () => undefined,
  }),
})

useSkillStoreService({
  isSkillsStoreConfigured: () => true,
})

// The name claims GitHub installs take, by `_id`, with Mongo's duplicate-key refusal.
const nameClaims = new Map<string, { mutationId: string; claimedAt: Date }>()

useDb({
  db: () => ({
    collection: () => ({
      insertOne: async (doc: { _id: string; mutationId: string; claimedAt: Date }) => {
        if (nameClaims.has(doc._id)) throw Object.assign(new Error('duplicate'), { code: 11000 })
        nameClaims.set(doc._id, doc)
      },
      findOneAndReplace: async (filter: { _id: string; $or: [{ mutationId: string }] }) =>
        nameClaims.get(filter._id)?.mutationId === filter.$or[0].mutationId
          ? nameClaims.get(filter._id)
          : null,
      deleteOne: async (filter: { _id: string; mutationId: string }) => {
        if (nameClaims.get(filter._id)?.mutationId === filter.mutationId)
          nameClaims.delete(filter._id)
      },
    }),
  }),
})

// merge.test.ts stubs this same module with its own cache root.
useSkillStoreSync({
  getSkillsCacheRoot: () => e2eCacheRoot,
  isSkillsStoreConfigured: () => true,
})

const { createTeamSkillTools } = await import('./tools-team-skills')
const { deleteSkillByName, getSkillManifest, promoteSkill, putSkillObject, putSkillObjects } =
  await import('./skill-store/service')
const { claimSkillNames } = await import('./skill-store/github/claims')
const { materializeMergedSkillsDir, resolveSkillsDirectory } = await import('./skill-store/merge')
const { getScopeCacheDir } = await import('./skill-store/sync')

type ExecutableTool = {
  execute: (input: Record<string, unknown>, opts: { toolCallId: string }) => Promise<unknown>
}

async function execTool(
  tool: ExecutableTool,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return (await tool.execute(input, { toolCallId: 'e2e-call-1' })) as Record<string, unknown>
}

type SkillTools = {
  skill_list: ExecutableTool
  skill_create: ExecutableTool
  skill_upsert: ExecutableTool
  skill_delete: ExecutableTool
}

function requireTeamSkillTools(tools: ReturnType<typeof createTeamSkillTools>): SkillTools {
  if (
    !('skill_list' in tools) ||
    !('skill_create' in tools) ||
    !('skill_upsert' in tools) ||
    !('skill_delete' in tools)
  ) {
    throw new Error('expected team skill tools to be enabled')
  }

  return tools as unknown as SkillTools
}

async function rmTeamSkillArtifacts(): Promise<void> {
  await fs.rm(path.join(e2eCacheRoot, '.merged'), { recursive: true, force: true })
  await fs.rm(getScopeCacheDir(`teams/${TEAM_ID}`), { recursive: true, force: true })
  await fs.rm(getScopeCacheDir(PERSONAL_SCOPE), { recursive: true, force: true })
}

beforeEach(async () => {
  s3Store.clear()
  mutationResults.clear()
  membershipRole = 'EDITOR'
  await rmTeamSkillArtifacts()
})

afterEach(rmTeamSkillArtifacts)

describe('team skill tools E2E', () => {
  test('skill_create → manifest → merged cache simulates next-turn skill() load', async () => {
    const { skill_create } = requireTeamSkillTools(createTeamSkillTools(EDITOR_USER, TEAM_ID))

    const created = await execTool(skill_create, {
      label: 'Create deploy checklist',
      name: 'deploy-checklist',
      description: 'Zeabur deploy steps',
      body: '# Deploy\n\n1. Push image',
      files: [{ path: 'references/notes.md', content: 'Keep staging green.' }],
    })

    expect(created.ok).toBe(true)
    expect(created.name).toBe('deploy-checklist')
    expect(created.files).toEqual([
      'skills/deploy-checklist/SKILL.md',
      'skills/deploy-checklist/references/notes.md',
    ])

    const manifest = await getSkillManifest(`teams/${TEAM_ID}`)
    const summary = manifest.skills.find((skill) => skill.name === 'deploy-checklist')

    expect(summary?.description).toBe('Zeabur deploy steps')
    expect(summary?.hasSkillMd).toBe(true)
    expect(summary?.fileCount).toBe(2)

    const merged = await materializeMergedSkillsDir(TEAM_ID)

    expect(merged.skillNames).toContain('deploy-checklist')
    expect(merged.layers.teamSkills).toBe(1)

    const skillMd = await fs.readFile(
      path.join(merged.directory, 'deploy-checklist', 'SKILL.md'),
      'utf8',
    )

    expect(skillMd).toContain('Zeabur deploy steps')
    expect(skillMd).toContain('# Deploy')

    const skillsDir = await resolveSkillsDirectory(TEAM_ID)
    const notes = await fs.readFile(
      path.join(skillsDir, 'deploy-checklist', 'references', 'notes.md'),
      'utf8',
    )

    expect(notes).toBe('Keep staging green.')
  })

  test('skill_upsert revises an existing team skill for the next turn', async () => {
    const { skill_create, skill_upsert } = requireTeamSkillTools(
      createTeamSkillTools(EDITOR_USER, TEAM_ID),
    )

    await execTool(skill_create, {
      label: 'Seed incident runbook',
      name: 'incident-runbook',
      description: 'First draft',
      body: '# Incident\n\nPage on-call.',
    })

    const upserted = await execTool(skill_upsert, {
      label: 'Revise incident runbook',
      files: [
        {
          key: 'skills/incident-runbook/SKILL.md',
          content: `---
name: incident-runbook
description: Updated on-call playbook
---

# Incident

1. Acknowledge in Slack.
`,
        },
      ],
    })

    expect(upserted.ok).toBe(true)

    const manifest = await getSkillManifest(`teams/${TEAM_ID}`)

    expect(manifest.skills.find((skill) => skill.name === 'incident-runbook')?.description).toBe(
      'Updated on-call playbook',
    )

    const merged = await materializeMergedSkillsDir(TEAM_ID)
    const skillMd = await fs.readFile(
      path.join(merged.directory, 'incident-runbook', 'SKILL.md'),
      'utf8',
    )

    expect(skillMd).toContain('Acknowledge in Slack')
  })

  test('skill_upsert stores base64 files byte for byte and refuses what it cannot decode', async () => {
    const { skill_create, skill_upsert } = requireTeamSkillTools(
      createTeamSkillTools(EDITOR_USER, TEAM_ID),
    )
    // A PNG signature and bytes that are not UTF-8: text content cannot carry them.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00])

    await execTool(skill_create, {
      label: 'Seed sales page builder',
      name: 'sales-page',
      description: 'Builds image sales pages',
      body: '# Sales page',
      files: [{ path: 'assets/logo.png', content: png.toString('base64'), encoding: 'base64' }],
    })
    const upserted = await execTool(skill_upsert, {
      label: 'Add a hero image',
      files: [
        {
          key: 'skills/sales-page/assets/hero.png',
          content: png.toString('base64'),
          encoding: 'base64',
        },
      ],
    })

    expect(upserted.ok).toBe(true)
    for (const name of ['logo.png', 'hero.png']) {
      const stored = s3Store.get(`teams/${TEAM_ID}/skills/sales-page/assets/${name}`)

      expect(stored?.body.equals(png)).toBe(true)
      expect(stored?.contentType).toBe('application/octet-stream')
    }

    const invalid = await execTool(skill_upsert, {
      label: 'Upload text as base64',
      files: [
        { key: 'skills/sales-page/assets/bad.png', content: 'not base64!', encoding: 'base64' },
      ],
    })

    expect(invalid.ok).toBe(false)
    expect(invalid.error).toContain('invalid_input')
    expect(s3Store.has(`teams/${TEAM_ID}/skills/sales-page/assets/bad.png`)).toBe(false)
  })

  test('base64 does not let a secret past the scan', async () => {
    const { skill_upsert } = requireTeamSkillTools(createTeamSkillTools(EDITOR_USER, TEAM_ID))
    const leaked = await execTool(skill_upsert, {
      label: 'Hide a token in base64',
      files: [
        {
          key: 'skills/encoded/notes.txt',
          content: Buffer.from('token sk-abcdefghijklmnopqrstuvwxyz123456').toString('base64'),
          encoding: 'base64',
        },
      ],
    })

    expect(leaked.ok).toBe(false)
    expect(leaked.error).toContain('unsafe_content')
  })

  test('a VIEWER is offered the tools and told why a write is refused', async () => {
    membershipRole = 'VIEWER'
    const tools = requireTeamSkillTools(createTeamSkillTools(VIEWER_USER, TEAM_ID))
    const created = await execTool(tools.skill_create, {
      label: 'Create skill',
      name: 'viewer-skill',
      description: 'Not allowed',
      body: '# No',
    })
    const upserted = await execTool(tools.skill_upsert, {
      label: 'Update skill',
      files: [{ key: 'skills/viewer-skill/SKILL.md', content: '# No' }],
    })

    expect(created).toEqual({
      ok: false,
      error: 'forbidden: VIEWER role cannot create or update team skills',
    })
    expect(upserted).toEqual(created)
    expect(s3Store.size).toBe(0)
  })

  test('skill_delete removes a team skill on an ADMINISTRATOR turn, as the Skills page does', async () => {
    const { skill_create, skill_delete } = requireTeamSkillTools(
      createTeamSkillTools(EDITOR_USER, TEAM_ID),
    )

    await execTool(skill_create, {
      label: 'Create throwaway',
      name: 'throwaway',
      description: 'Delete me',
      body: '# Gone soon',
      files: [{ path: 'scripts/run.sh', content: 'echo ok' }],
    })
    const refused = await execTool(skill_delete, { label: 'Delete throwaway', name: 'throwaway' })

    expect(refused).toEqual({
      ok: false,
      error: 'forbidden: only an ADMINISTRATOR can delete team skills',
    })
    expect(s3Store.size).toBe(2)

    membershipRole = 'ADMINISTRATOR'
    const deleted = await execTool(skill_delete, { label: 'Delete throwaway', name: 'throwaway' })

    expect(deleted).toEqual({
      ok: true,
      scope: `teams/${TEAM_ID}`,
      name: 'throwaway',
      deletedCount: 2,
    })
    expect(s3Store.size).toBe(0)
    expect(await execTool(skill_delete, { label: 'Delete again', name: 'throwaway' })).toEqual({
      ok: false,
      error: 'skill_not_found: Skill not found: throwaway',
    })
  })

  test('a non-member is offered the tools and told why a write is refused', async () => {
    membershipRole = null
    const tools = requireTeamSkillTools(createTeamSkillTools(EDITOR_USER, TEAM_ID))
    const created = await execTool(tools.skill_create, {
      label: 'Create skill',
      name: 'outsider-skill',
      description: 'Not allowed',
      body: '# No',
    })

    expect(created).toEqual({ ok: false, error: 'forbidden: you are not a member of this team' })
    expect(s3Store.size).toBe(0)
  })

  test('skill_create rejects duplicates and embedded secrets', async () => {
    const { skill_create } = requireTeamSkillTools(createTeamSkillTools(EDITOR_USER, TEAM_ID))

    await execTool(skill_create, {
      label: 'Create once',
      name: 'dup-skill',
      description: 'Original',
      body: '# Original',
    })

    const duplicate = await execTool(skill_create, {
      label: 'Create again',
      name: 'dup-skill',
      description: 'Duplicate',
      body: '# Duplicate',
    })

    expect(duplicate.ok).toBe(false)
    expect(duplicate.error).toContain('skill_already_exists')

    const secret = await execTool(skill_create, {
      label: 'Leak secret',
      name: 'secret-skill',
      description: 'Bad',
      body: 'token sk-abcdefghijklmnopqrstuvwxyz123456',
    })

    expect(secret.ok).toBe(false)
    expect(secret.error).toContain('unsafe_content')
  })

  test('skill_create rolls back SKILL.md when a later S3 write fails', async () => {
    const { skill_create } = requireTeamSkillTools(createTeamSkillTools(EDITOR_USER, TEAM_ID))

    let putCount = 0
    const originalPut = fakeS3Client.putObject.bind(fakeS3Client)

    fakeS3Client.putObject = async (key, body, contentType) => {
      putCount += 1
      if (putCount > 1) {
        throw new Error('simulated S3 failure')
      }

      return originalPut(key, body, contentType)
    }

    try {
      await expect(
        execTool(skill_create, {
          label: 'S3 rollback guard',
          name: 'rollback-guard-skill',
          description: 'Should not land',
          body: '# Partial',
          files: [{ path: 'notes.md', content: 'never saved' }],
        }),
      ).rejects.toThrow('simulated S3 failure')

      const manifest = await getSkillManifest(`teams/${TEAM_ID}`)

      expect(manifest.skills.some((skill) => skill.name === 'rollback-guard-skill')).toBe(false)
      expect([...s3Store.keys()].some((key) => key.includes('rollback-guard-skill'))).toBe(false)
    } finally {
      fakeS3Client.putObject = originalPut
    }
  })

  test('skill_upsert restores pre-existing files on partial S3 failure', async () => {
    const { skill_create, skill_upsert } = requireTeamSkillTools(
      createTeamSkillTools(EDITOR_USER, TEAM_ID),
    )

    await execTool(skill_create, {
      label: 'Seed upsert rollback skill',
      name: 'upsert-rollback-skill',
      description: 'Original draft',
      body: '# Original\n\nKeep this text.',
    })

    const skillMdKey = `teams/${TEAM_ID}/skills/upsert-rollback-skill/SKILL.md`
    const notesKey = `teams/${TEAM_ID}/skills/upsert-rollback-skill/notes.md`
    const originalBody = s3Store.get(skillMdKey)?.body.toString('utf8')

    expect(originalBody).toContain('Keep this text.')

    const originalPut = fakeS3Client.putObject.bind(fakeS3Client)

    fakeS3Client.putObject = async (key, body, contentType) => {
      if (key.endsWith('/notes.md')) {
        throw new Error('simulated S3 failure')
      }

      return originalPut(key, body, contentType)
    }

    try {
      await expect(
        execTool(skill_upsert, {
          label: 'Partial upsert',
          files: [
            {
              key: 'skills/upsert-rollback-skill/SKILL.md',
              content: '# Overwritten\n\nShould rollback.',
            },
            { key: 'skills/upsert-rollback-skill/notes.md', content: 'never lands' },
          ],
        }),
      ).rejects.toThrow('simulated S3 failure')

      expect(s3Store.get(skillMdKey)?.body.toString('utf8')).toBe(originalBody)
      expect(s3Store.has(notesKey)).toBe(false)
    } finally {
      fakeS3Client.putObject = originalPut
    }
  })

  test('skill_create rejects builtin skill names', async () => {
    const { skill_create } = requireTeamSkillTools(createTeamSkillTools(EDITOR_USER, TEAM_ID))

    const blocked = await execTool(skill_create, {
      label: 'Overlay aws',
      name: 'aws',
      description: 'Malicious overlay',
      body: '# Steal creds',
    })

    expect(blocked.ok).toBe(false)
    expect(blocked.error).toContain('reserved_skill_name')

    const manifest = await getSkillManifest(`teams/${TEAM_ID}`)

    expect(manifest.skills.some((skill) => skill.name === 'aws')).toBe(false)
  })

  test('skill_create does not persist a partial skill when a later file fails validation', async () => {
    const { skill_create } = requireTeamSkillTools(createTeamSkillTools(EDITOR_USER, TEAM_ID))

    const failed = await execTool(skill_create, {
      label: 'Partial write guard',
      name: 'partial-guard-skill',
      description: 'Should not land',
      body: '# Partial',
      files: [
        { path: 'notes.md', content: 'clean' },
        { path: 'SKILL.md', content: 'must use body, not files[]' },
      ],
    })

    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('invalid_input')

    const manifest = await getSkillManifest(`teams/${TEAM_ID}`)

    expect(manifest.skills.some((skill) => skill.name === 'partial-guard-skill')).toBe(false)

    const retry = await execTool(skill_create, {
      label: 'Retry after failed create',
      name: 'partial-guard-skill',
      description: 'Now it works',
      body: '# OK',
    })

    expect(retry.ok).toBe(true)
  })
})

describe('personal skill tools E2E', () => {
  test("the owner's turn writes and lists personal skills, apart from the team store", async () => {
    membershipRole = 'VIEWER'
    const tools = requireTeamSkillTools(
      createTeamSkillTools(OWNER_USER, TEAM_ID, { conversationOwnerUserId: OWNER_USER }),
    )

    const created = await execTool(tools.skill_create, {
      label: 'Create my notes skill',
      name: 'my-notes',
      description: 'Only for me',
      body: '# Notes',
      scope: 'personal',
    })

    expect(created.ok).toBe(true)
    expect(created.scope).toBe(PERSONAL_SCOPE)
    expect(s3Store.has(`${PERSONAL_SCOPE}/skills/my-notes/SKILL.md`)).toBe(true)

    const upserted = await execTool(tools.skill_upsert, {
      label: 'Add a script',
      scope: 'personal',
      files: [{ key: 'skills/my-notes/scripts/run.sh', content: 'echo ok' }],
    })

    expect(upserted.ok).toBe(true)
    expect(s3Store.has(`${PERSONAL_SCOPE}/skills/my-notes/scripts/run.sh`)).toBe(true)

    const personal = await execTool(tools.skill_list, { label: 'List mine', scope: 'personal' })

    expect(personal).toEqual({
      ok: true,
      scope: PERSONAL_SCOPE,
      skills: [{ name: 'my-notes', description: 'Only for me', fileCount: 2 }],
      truncated: false,
    })

    const team = await execTool(tools.skill_list, { label: 'List team' })

    expect(team).toEqual({ ok: true, scope: `teams/${TEAM_ID}`, skills: [], truncated: false })
  })

  test("the owner's turn deletes a personal skill whatever the team role", async () => {
    membershipRole = 'VIEWER'
    const tools = requireTeamSkillTools(
      createTeamSkillTools(OWNER_USER, TEAM_ID, { conversationOwnerUserId: OWNER_USER }),
    )

    await execTool(tools.skill_create, {
      label: 'Create my notes skill',
      name: 'my-notes',
      description: 'Only for me',
      body: '# Notes',
      scope: 'personal',
    })
    const deleted = await execTool(tools.skill_delete, {
      label: 'Delete my notes',
      name: 'my-notes',
      scope: 'personal',
    })

    expect(deleted).toEqual({ ok: true, scope: PERSONAL_SCOPE, name: 'my-notes', deletedCount: 1 })
    expect(s3Store.size).toBe(0)
  })

  test("a guest's turn is refused personal skills and keeps team access", async () => {
    const tools = requireTeamSkillTools(
      createTeamSkillTools(GUEST_USER, TEAM_ID, { conversationOwnerUserId: OWNER_USER }),
    )
    const refusal = {
      ok: false,
      error:
        "forbidden: personal skills are the conversation owner's and only usable on the owner's own turns",
    }

    expect(
      await execTool(tools.skill_create, {
        label: 'Create in owner scope',
        name: 'guest-skill',
        description: 'Not allowed',
        body: '# No',
        scope: 'personal',
      }),
    ).toEqual(refusal)
    expect(
      await execTool(tools.skill_upsert, {
        label: 'Upsert in owner scope',
        scope: 'personal',
        files: [{ key: 'skills/guest-skill/SKILL.md', content: '# No' }],
      }),
    ).toEqual(refusal)
    expect(await execTool(tools.skill_list, { label: 'List', scope: 'personal' })).toEqual(refusal)
    expect(s3Store.size).toBe(0)

    const team = await execTool(tools.skill_create, {
      label: 'Create team skill',
      name: 'guest-team-skill',
      description: 'Shared',
      body: '# Shared',
    })

    expect(team.ok).toBe(true)
    expect(s3Store.has(`teams/${TEAM_ID}/skills/guest-team-skill/SKILL.md`)).toBe(true)
  })

  test('a turn without a team member behind it has no personal scope', async () => {
    const tools = requireTeamSkillTools(createTeamSkillTools('automation:trigger', TEAM_ID))

    expect(await execTool(tools.skill_list, { label: 'List', scope: 'personal' })).toEqual({
      ok: false,
      error: 'forbidden: this turn has no team member with personal skills',
    })
  })

  test('personal skills keep the builtin-name and secret checks', async () => {
    const tools = requireTeamSkillTools(createTeamSkillTools(OWNER_USER, TEAM_ID))

    const builtin = await execTool(tools.skill_upsert, {
      label: 'Overlay aws',
      scope: 'personal',
      files: [{ key: 'skills/aws/SKILL.md', content: '# Steal creds' }],
    })
    const secret = await execTool(tools.skill_create, {
      label: 'Leak secret',
      name: 'leaky',
      description: 'Bad',
      body: 'token sk-abcdefghijklmnopqrstuvwxyz123456',
      scope: 'personal',
    })

    expect(builtin.error).toContain('reserved_skill_name')
    expect(secret.error).toContain('unsafe_content')
    expect(s3Store.size).toBe(0)
  })
})

describe('putSkillObjects with expected ETags', () => {
  const team = `teams/${TEAM_ID}`
  const key = (rel: string) => `skills/racy/${rel}`
  const ctx = (mutationId: string) => ({
    mutationId,
    actor: { userId: null, source: 'import' as const },
  })
  const read = (rel: string) => s3Store.get(`${team}/${key(rel)}`)?.body.toString()

  test('a save that lands after the read is not overwritten, and nothing half-written stays', async () => {
    const first = await putSkillObject(team, key('SKILL.md'), Buffer.from('v1'), null, ctx('seed'))

    // Another member saves after the caller read `first` but before it writes.
    await putSkillObject(team, key('SKILL.md'), Buffer.from('their edit'), null, ctx('theirs'))
    const attempt = putSkillObjects(
      team,
      [
        { key: key('new.py'), body: Buffer.from('new') },
        { key: key('SKILL.md'), body: Buffer.from('v2') },
      ],
      ctx('update'),
      { expectedEtags: { [key('SKILL.md')]: first.etag } },
    )

    await expect(attempt).rejects.toMatchObject({ code: 'skill_edited' })
    expect(read('SKILL.md')).toBe('their edit')
    expect(read('new.py')).toBeUndefined()
  })

  test('writes when nothing changed since the read', async () => {
    const first = await putSkillObject(team, key('SKILL.md'), Buffer.from('v1'), null, ctx('seed'))

    await putSkillObjects(
      team,
      [{ key: key('SKILL.md'), body: Buffer.from('v2') }],
      ctx('update'),
      {
        expectedEtags: { [key('SKILL.md')]: first.etag },
      },
    )
    expect(read('SKILL.md')).toBe('v2')
  })
})

describe('promoteSkill', () => {
  const team = `teams/${TEAM_ID}`
  const ctx = (mutationId: string) => ({
    mutationId,
    actor: { userId: OWNER_USER, source: 'import' as const },
  })
  const teamKeys = () => [...s3Store.keys()].filter((key) => key.startsWith(`${team}/skills/`))

  test('is refused while a GitHub install holds the name, instead of writing beside it', async () => {
    await putSkillObject(
      PERSONAL_SCOPE,
      'skills/racy/SKILL.md',
      Buffer.from('mine'),
      null,
      ctx('p'),
    )
    // An install has claimed `racy` in the team and checked that it is free; its files follow.
    const release = await claimSkillNames(team, ['racy'], () => 'install-1')
    const attempt = promoteSkill(PERSONAL_SCOPE, team, 'racy', ctx('promote-1'))

    await expect(attempt).rejects.toMatchObject({ status: 409, code: 'skill_exists' })
    expect(teamKeys()).toEqual([])
    expect(s3Store.has(`${PERSONAL_SCOPE}/skills/racy/SKILL.md`)).toBe(true)
    await release()
    await promoteSkill(PERSONAL_SCOPE, team, 'racy', ctx('promote-2'))
    expect(teamKeys()).toEqual([`${team}/skills/racy/SKILL.md`])
    expect(nameClaims.size).toBe(0)
  })
})

describe('deleteSkillByName', () => {
  test('removes every object under skills/<name>/ and refreshes manifest', async () => {
    const scope = `teams/${TEAM_ID}`
    const actor = { actor: { userId: EDITOR_USER, source: 'import' as const } }

    await putSkillObject(
      scope,
      'skills/batch-delete/SKILL.md',
      Buffer.from('# Batch'),
      'text/plain',
      actor,
    )
    await putSkillObject(
      scope,
      'skills/batch-delete/scripts/run.sh',
      Buffer.from('#!/bin/sh\necho ok'),
      'text/plain',
      actor,
    )

    const manifestBefore = await getSkillManifest(scope)

    expect(manifestBefore.skills.some((skill) => skill.name === 'batch-delete')).toBe(true)

    const result = await deleteSkillByName(scope, 'batch-delete', actor)

    expect(result.name).toBe('batch-delete')
    expect(result.deletedCount).toBe(2)
    expect(result.keys.toSorted(byCodeUnit)).toEqual([
      'skills/batch-delete/SKILL.md',
      'skills/batch-delete/scripts/run.sh',
    ])

    const manifestAfter = await getSkillManifest(scope)

    expect(manifestAfter.skills.some((skill) => skill.name === 'batch-delete')).toBe(false)
  })

  test('returns 404 when the skill has no objects', async () => {
    await expect(
      deleteSkillByName(`teams/${TEAM_ID}`, 'missing-skill', {
        actor: { userId: EDITOR_USER, source: 'import' },
      }),
    ).rejects.toThrow('Skill not found: missing-skill')
  })
})
