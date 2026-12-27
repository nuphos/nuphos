import { AppError } from '@/lib/errors'
import { plaintextRefused } from '@/lib/team-encryption'

/**
 * The server stores a channel post as it receives it, so an end-to-end encrypted team
 * (nuphos/nuphos#7147) posts only sealed text, and no file. Returns the team it checked.
 */
export async function assertSealedPost(teamId: string, body: Record<string, unknown>) {
  const text = typeof body.text === 'string' ? body.text.trim() : ''

  if (await plaintextRefused(teamId, text || undefined, body.upload || undefined))
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'This team is end-to-end encrypted: a post takes only sealed text, without a file',
    )

  return teamId
}
