import { call } from './client.ts'
import { requirePathId } from './request-path.ts'

export async function boardsCreate(teamId: string, input: unknown): Promise<unknown> {
  return call('POST', `/teams/${requirePathId(teamId, 'teamId')}/boards`, input, { retry: false })
}
