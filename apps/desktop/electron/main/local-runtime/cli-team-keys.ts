import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import type { Keys } from '../../vault/turns.ts'

/**
 * The team key's versions this computer was approved for (nuphos/nuphos#7150), which the CLI reads
 * with its device credential and opens with the computer's own Vault key. Read afresh for each
 * turn, so a new version or a removal applies at once; without one the turn is refused with the
 * CLI's words, which ask an administrator to approve this computer.
 */
export const cliTeamKeys =
  (cli: string): Keys =>
  async (teamId) => {
    try {
      const { stdout } = await promisify(execFile)(
        cli,
        ['vault', 'team', 'keys', '--team', teamId],
        { encoding: 'utf8', timeout: 10_000 },
      )
      const keys = parsed(stdout)

      return new Map(keys.map(({ version, key }) => [version, Buffer.from(key, 'base64')]))
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim()

      throw stderr ? new Error(stderr.replace(/^nuphos: /u, '')) : error
    }
  }

/** The CLI's output. Not its parse error, which would quote it: the team key. */
function parsed(stdout: string): { version: number; key: string }[] {
  try {
    return JSON.parse(stdout) as { version: number; key: string }[]
  } catch {
    throw new Error('The Nuphos CLI could not read the team key')
  }
}
