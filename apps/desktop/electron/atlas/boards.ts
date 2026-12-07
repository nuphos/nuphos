import { call } from './client'

export async function boardsCreate(teamId: string, input: unknown): Promise<unknown> {
  return call('POST', `/teams/${teamId}/boards`, input, { retry: false })
}
