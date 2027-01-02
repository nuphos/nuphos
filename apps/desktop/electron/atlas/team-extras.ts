import { appendQuery, call, callMultipart } from './client.ts'
import { requirePathId } from './request-path.ts'

const team = (teamId: string) => `/teams/${requirePathId(teamId, 'teamId')}`
const diagram = (t: string, id: string) =>
  `${team(t)}/architecture-diagrams/${requirePathId(id, 'diagramId')}`
const design = (t: string, id: string) => `${team(t)}/designs/${requirePathId(id, 'designId')}`

export async function archListDiagrams(teamId: string): Promise<unknown> {
  const data = await call<{ diagrams: unknown[] }>('GET', `${team(teamId)}/architecture-diagrams`)

  return data.diagrams ?? []
}
export async function archGetDiagram(teamId: string, diagramId: string): Promise<unknown> {
  return call('GET', diagram(teamId, diagramId))
}
export async function archCreateDiagram(teamId: string, name: string): Promise<unknown> {
  return call('POST', `${team(teamId)}/architecture-diagrams`, { name }, { retry: false })
}
export async function archSaveDiagram(
  teamId: string,
  diagramId: string,
  patch: { updatedAt?: string },
): Promise<unknown> {
  const { updatedAt, ...body } = patch

  return call('PUT', appendQuery(diagram(teamId, diagramId), { updatedAt }), body)
}
export async function archDeleteDiagram(teamId: string, diagramId: string): Promise<void> {
  await call('DELETE', diagram(teamId, diagramId))
}

// --- Designs ---

export async function designsList(teamId: string): Promise<unknown> {
  const data = await call<{ designs: unknown[] }>('GET', `${team(teamId)}/designs`)

  return data.designs ?? []
}
export async function designsStamp(teamId: string, designId: string): Promise<unknown> {
  return call('GET', `${design(teamId, designId)}/stamp`)
}
export async function designsGet(teamId: string, designId: string): Promise<unknown> {
  return call('GET', design(teamId, designId))
}
export async function designsCreate(teamId: string, input: unknown): Promise<unknown> {
  return call('POST', `${team(teamId)}/designs`, input, { retry: false })
}
export async function designsReplace(
  teamId: string,
  designId: string,
  patch: unknown,
): Promise<unknown> {
  return call('PUT', design(teamId, designId), patch)
}
export async function designsApplyOps(
  teamId: string,
  designId: string,
  ops: unknown,
): Promise<unknown> {
  return call('POST', `${design(teamId, designId)}/ops`, { ops }, { retry: false })
}
export async function designsDelete(teamId: string, designId: string): Promise<void> {
  await call('DELETE', design(teamId, designId))
}

// --- Skills (S3-backed agent skills store) ---
// `scope` picks the team store (default) or the caller's own personal skills.

export type SkillScope = 'team' | 'personal'

function skillsRoute(
  teamId: string,
  tail: string,
  scope: SkillScope | undefined,
  params: Record<string, string> = {},
): string {
  return appendQuery(`${team(teamId)}/skills/${tail}`, {
    ...params,
    scope: scope === 'personal' ? scope : undefined,
  })
}

export async function teamSkillsGetManifest(teamId: string, scope?: SkillScope): Promise<unknown> {
  return call('GET', skillsRoute(teamId, 'manifest', scope))
}

export async function teamSkillsListObjects(teamId: string, scope?: SkillScope): Promise<unknown> {
  return call('GET', skillsRoute(teamId, 'objects', scope))
}

export async function teamSkillsGetObject(
  teamId: string,
  key: string,
  scope?: SkillScope,
): Promise<unknown> {
  return call('GET', skillsRoute(teamId, 'object', scope, { key }))
}

export async function teamSkillsGetHistory(
  teamId: string,
  name: string,
  scope?: SkillScope,
): Promise<unknown> {
  return call('GET', skillsRoute(teamId, 'history', scope, { name }))
}

export async function teamSkillsPutObject(
  teamId: string,
  key: string,
  file: { filename: string; bytes: Uint8Array; contentType?: string },
  scope?: SkillScope,
): Promise<unknown> {
  return callMultipart(skillsRoute(teamId, 'object', scope), { key }, file, { timeoutMs: 120_000 })
}

export async function teamSkillsDeleteObject(
  teamId: string,
  key: string,
  scope?: SkillScope,
): Promise<void> {
  await call('DELETE', skillsRoute(teamId, 'object', scope, { key }))
}

export async function teamSkillsDeleteSkill(
  teamId: string,
  name: string,
  scope?: SkillScope,
): Promise<{ name: string; deletedCount: number; keys: string[] }> {
  return call('DELETE', skillsRoute(teamId, 'skill', scope, { name }))
}

/** Lists the skills a public GitHub repository offers; the backend downloads it. */
export async function teamSkillsGithubPreview(
  teamId: string,
  source: string,
  scope?: SkillScope,
): Promise<unknown> {
  return call(
    'POST',
    skillsRoute(teamId, 'github/preview', scope),
    { source },
    { timeoutMs: 120_000 },
  )
}

export async function teamSkillsGithubInstall(
  teamId: string,
  input: { source: string; commitSha: string; names: string[] },
  scope?: SkillScope,
): Promise<unknown> {
  return call('POST', skillsRoute(teamId, 'github/install', scope), input, { timeoutMs: 120_000 })
}

/** Compares every skill installed from GitHub with its source. */
export async function teamSkillsGithubUpdates(
  teamId: string,
  scope?: SkillScope,
): Promise<unknown> {
  return call('POST', skillsRoute(teamId, 'github/updates', scope), {}, { timeoutMs: 180_000 })
}

export async function teamSkillsGithubUpdate(
  teamId: string,
  input: { names: string[]; overwriteEdited: string[]; commits: Record<string, string> },
  scope?: SkillScope,
): Promise<unknown> {
  return call('POST', skillsRoute(teamId, 'github/update', scope), input, { timeoutMs: 180_000 })
}

/** Move one of the caller's personal skills into the team store. */
export async function teamSkillsPromote(teamId: string, name: string): Promise<unknown> {
  return call('POST', skillsRoute(teamId, 'promote', undefined, { name }))
}
