import { ObjectId } from 'mongodb'

import { canSeeBinding } from '@/lib/byos/access'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { canRequestUseBinding } from '@/middleware/auth/binding-access'
import { teamByosBindings } from '@/models'

import type { TeamAuthVariables } from '@/middleware/auth/types'
import type { BindingAccess, MonidIntegrationBinding } from '@/models'
import type { MiddlewareHandler } from 'hono'

export type MonidIntegrationVariables = TeamAuthVariables & {
  monidIntegrationId: string
  monidIntegrationLabel: string
  monidAccess?: BindingAccess
  monidBinding: MonidIntegrationBinding
}

export async function findMonidIntegration(
  teamId: ObjectId,
  bindingId: ObjectId,
): Promise<MonidIntegrationBinding | null> {
  const doc = await teamByosBindings().findOne(
    { _id: teamId },
    { projection: { monidIntegrations: 1 } },
  )

  return (doc?.monidIntegrations ?? []).find((b) => b.id.equals(bindingId)) ?? null
}

export function requireMonidIntegration(): MiddlewareHandler<{
  Variables: MonidIntegrationVariables
}> {
  return async (c, next) => {
    const param = c.req.param('integrationId')

    if (!param || !/^[a-f0-9]{24}$/i.test(param)) {
      throw new AppError(
        400,
        'invalid_integration_id',
        'integrationId must be a 24-character hex ObjectId',
      )
    }
    const teamId = parseObjectId(c.get('teamId'), 'teamId')
    const binding = await findMonidIntegration(teamId, new ObjectId(param))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'monid_integration_not_bound',
        `Monid integration ${param} is not bound to this team`,
      )
    }
    c.set('monidIntegrationId', param)
    c.set('monidIntegrationLabel', binding.label)
    c.set('monidAccess', binding.access)
    c.set('monidBinding', binding)
    await next()
  }
}

export function requireMonidMemberAccess(): MiddlewareHandler<{
  Variables: MonidIntegrationVariables
}> {
  return async (c, next) => {
    if (!canRequestUseBinding(c, c.get('monidAccess'))) {
      throw new AppError(
        403,
        'monid_integration_access_denied',
        'You are not allowed to use this Monid integration binding',
      )
    }
    await next()
  }
}
