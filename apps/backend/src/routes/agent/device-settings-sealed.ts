import { z } from 'zod'

import { AppError } from '@/lib/errors'
import { assertOpensSettings, plaintextRefused } from '@/lib/team-encryption'

import type { LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'

/**
 * Settings as a device sends them, or sealed for the computer with only `beside` left to read.
 * Chosen by `sealed`, not tried in turn, so a plain one still names the field that is wrong.
 */
export const sealedOr = <
  B extends z.ZodRawShape,
  K extends z.UnknownKeysParam,
  P extends z.ZodTypeAny,
>(
  beside: z.ZodObject<B, K>,
  plain: P,
) => {
  const sealed = beside.extend({ sealed: z.string().max(16_000) })

  return z.unknown().transform((sent, ctx): z.output<typeof sealed> | z.output<P> => {
    const read = ('sealed' in Object(sent) ? sealed : plain).safeParse(sent)

    read.error?.issues.forEach((issue) => {
      ctx.addIssue(issue)
    })

    return read.data
  })
}

/**
 * A computer's settings pass through the server on their way from another device, so an
 * end-to-end encrypted team (nuphos/nuphos#7147) sends them only sealed for that computer.
 */
export async function assertSealedSettings(
  teamId: string,
  settings: object,
  status?: LocalRuntimeStatus,
) {
  if (await plaintextRefused(teamId, 'sealed' in settings ? settings.sealed : settings))
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'This team is end-to-end encrypted: update the app to change this computer’s settings',
    )
  if ('sealed' in settings) assertOpensSettings(status)
}
