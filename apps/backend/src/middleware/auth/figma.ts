import { ObjectId } from 'mongodb'

import { canSeeBinding } from '@/lib/byos/access'
import { findFigmaIntegration } from '@/lib/byos/figma'
import { AppError } from '@/lib/errors'
import { parseObjectId } from '@/lib/objectid'
import { canRequestUseBinding } from '@/middleware/auth/binding-access'

import type { TeamAuthVariables } from '@/middleware/auth/types'
import type { BindingAccess, FigmaIntegrationBinding } from '@/models'
import type { MiddlewareHandler } from 'hono'

export type FigmaIntegrationVariables = TeamAuthVariables & {
  figmaIntegrationId: string
  figmaIntegrationLabel: string
  figmaAccess?: BindingAccess
  /** The binding used for server-side requests through Composio. */
  figmaBinding: FigmaIntegrationBinding
}

export function requireFigmaIntegration(): MiddlewareHandler<{
  Variables: FigmaIntegrationVariables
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
    const binding = await findFigmaIntegration(teamId, new ObjectId(param))

    if (!binding || !canSeeBinding(binding.access, c.get('userId'))) {
      throw new AppError(
        404,
        'figma_integration_not_bound',
        `Figma integration ${param} is not bound to this team`,
      )
    }
    c.set('figmaIntegrationId', param)
    c.set('figmaIntegrationLabel', binding.label)
    c.set('figmaAccess', binding.access)
    c.set('figmaBinding', binding)
    await next()
  }
}

export function requireFigmaMemberAccess(): MiddlewareHandler<{
  Variables: FigmaIntegrationVariables
}> {
  return async (c, next) => {
    const access = c.get('figmaAccess')
    // Like Trello, a Figma binding without a list is closed, not team-wide.
    const closed = { updatedAt: new Date(0), updatedBy: '', ...access }

    if (!canRequestUseBinding(c, { ...closed, memberAllowList: access?.memberAllowList ?? [] })) {
      throw new AppError(
        403,
        'figma_integration_access_denied',
        'You are not allowed to use this Figma integration binding',
      )
    }
    await next()
  }
}
