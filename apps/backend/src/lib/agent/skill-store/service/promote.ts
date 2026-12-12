import { AppError } from '@/lib/errors'

import { claimSkillNames } from '../github/claims'
import { normalizeSkillScope } from '../scope'

import { deleteSkillByName } from './delete'
import { putSkillObjects } from './put'
import {
  listSkillPackageObjects,
  requireSkillsStore,
  scopeRelativeKey,
  validateSkillName,
} from './shared'

import type { SkillMutationContext, SkillObject } from './types'

/**
 * Move one skill package between scopes. The source copy is removed once the
 * destination holds it, so a promoted personal skill cannot keep shadowing the
 * team copy it became. If the copy lands and the removal fails, nothing is
 * lost: the source stays, and a second attempt stops at the exists check until
 * the leftover is deleted by hand.
 */
export async function promoteSkill(
  fromScope: string,
  toScope: string,
  name: string,
  context: SkillMutationContext,
): Promise<SkillObject[]> {
  const from = normalizeSkillScope(fromScope)
  const skillName = validateSkillName(name)
  const s3 = requireSkillsStore(from)
  const objects = await listSkillPackageObjects(s3, from, skillName)

  if (objects.length === 0) {
    throw new AppError(404, 'skill_not_found', `Skill not found: ${skillName}`)
  }
  const to = normalizeSkillScope(toScope)
  // Each half is its own mutation in the history, under an id derived from the request's.
  const step = (suffix: string): SkillMutationContext => ({
    ...context,
    mutationId: context.mutationId ? `${context.mutationId}:${suffix}` : undefined,
  })
  // The name claim a GitHub install takes, so the two cannot both write one package.
  const release = await claimSkillNames(to, [skillName], () => step('promote').mutationId)
  let saved: SkillObject[]

  try {
    if ((await listSkillPackageObjects(s3, to, skillName)).length > 0) {
      throw new AppError(409, 'skill_exists', `A skill named ${skillName} already exists there`)
    }
    const writes = await Promise.all(
      objects.map(async (object) => ({
        key: scopeRelativeKey(from, object.key),
        body: await s3.getObjectBody(object.key),
      })),
    )

    saved = await putSkillObjects(to, writes, step('promote'))
  } finally {
    await release()
  }
  await deleteSkillByName(from, skillName, step('promote-cleanup'))

  return saved
}
