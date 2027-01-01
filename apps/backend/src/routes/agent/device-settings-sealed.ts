import { AppError } from '@/lib/errors'
import { plaintextRefused } from '@/lib/team-encryption'

/**
 * A computer's settings pass through the server on their way from another device, so an
 * end-to-end encrypted team (nuphos/nuphos#7147) sends them only sealed for that computer.
 */
export async function assertSealedSettings(teamId: string, settings: object) {
  if (await plaintextRefused(teamId, 'sealed' in settings ? settings.sealed : settings))
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'This team is end-to-end encrypted: update the app to change this computer’s settings',
    )
}
