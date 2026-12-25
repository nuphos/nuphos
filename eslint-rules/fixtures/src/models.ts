import type { Collection, Db } from 'mongodb'

declare const db: () => Db

export type Team = { name: string }
export const TEAM_KINDS = ['a', 'b'] as const
export const emptyTeam = (): Team => ({ name: '' })
export const setupIndexes = async (): Promise<void> => {}
export const teams = (): Collection<Team> => db().collection<Team>('teams')
// The return type is inferred, as in `models/boards.ts`.
export const boards = () => db().collection<Team>('boards')
export const openTeams = async () => db().collection<Team>('teams')
export const teamRows = db().collection<Team>('teams')
