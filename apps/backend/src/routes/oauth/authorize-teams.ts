import { getMyTeams } from '@/lib/identity'
import { signTeamChoiceToken } from '@/lib/oauth/team-choice-token'

import { consentPage, oneClickConsentPage } from './consent-pages'
import { CONSENT_TOKEN_TTL_SEC } from './shared'
import { teamChoicePage } from './team-choice-page'

import type { AuthorizeParams } from './authorize-validate'
import type { TeamOption } from './consent-pages'

export type AuthorizeFlow =
  | { kind: 'email' }
  | { kind: 'one-click'; email: string; consentToken: string }
  | { kind: 'team-choice'; token: string }

export const INVALID_TEAM_ERROR = 'You can only limit access to teams you belong to.'
export const EXPLICIT_TEAM_ERROR =
  'Choose at least one team to limit access to, or select “Allow all teams I belong to”.'

export async function teamOptions(userId: string): Promise<TeamOption[]> {
  return (await getMyTeams(userId)).map(({ id, name }) => ({ id, name }))
}

export function withoutTeamIds(params: AuthorizeParams): AuthorizeParams {
  const { teamIds: _ignored, ...rest } = params

  return rest
}

export function withTeamIds(params: AuthorizeParams, teamIds: string[]): AuthorizeParams {
  const rest = withoutTeamIds(params)

  return teamIds.length ? { ...rest, teamIds } : rest
}

export function requestedTeamsValid(params: AuthorizeParams, teams: TeamOption[]): boolean {
  const allowed = new Set(teams.map((team) => team.id))

  return (params.teamIds ?? []).every((id) => allowed.has(id))
}

export function validRequestedTeams(params: AuthorizeParams, teams: TeamOption[]): string[] {
  const allowed = new Set(teams.map((team) => team.id))

  return (params.teamIds ?? []).filter((id) => allowed.has(id))
}

/**
 * Once the person is verified (by email code or second factor), show the team
 * picker whenever they belong to any teams so one page owns the choice.
 */
export async function teamChoiceStep(input: {
  userId: string
  params: AuthorizeParams
  clientName: string | null
  approvedAt: Date
  explicitTeamChoice?: boolean
}): Promise<{ html: string; status: 200 | 400 } | null> {
  const teams = await teamOptions(input.userId)

  if (!teams.length) return null
  const token = signTeamChoiceToken({
    userId: input.userId,
    clientId: input.params.clientId,
    approvedAt: input.approvedAt,
    ttlSec: CONSENT_TOKEN_TTL_SEC,
  })

  if (!requestedTeamsValid(input.params, teams)) {
    return {
      html: teamChoicePage(withTeamIds(input.params, validRequestedTeams(input.params, teams)), {
        clientName: input.clientName,
        token,
        teams,
        error: INVALID_TEAM_ERROR,
        explicitTeamChoice: true,
      }),
      status: 400,
    }
  }

  return {
    html: teamChoicePage(input.params, {
      clientName: input.clientName,
      token,
      teams,
      explicitTeamChoice: input.explicitTeamChoice,
    }),
    status: 200,
  }
}

export async function teamSelectionErrorPage(input: {
  flow: AuthorizeFlow
  params: AuthorizeParams
  clientName: string | null
  userId: string
  selected: string[]
  error: string
}): Promise<{ html: string; status: 400 }> {
  const teams = await teamOptions(input.userId)
  const retry = withTeamIds(input.params, input.selected)
  const options = {
    clientName: input.clientName,
    teams,
    error: input.error,
    explicitTeamChoice: true,
  }

  if (input.flow.kind === 'one-click')
    return {
      html: oneClickConsentPage(retry, {
        ...options,
        email: input.flow.email,
        consentToken: input.flow.consentToken,
      }),
      status: 400,
    }
  if (input.flow.kind === 'team-choice')
    return { html: teamChoicePage(retry, { ...options, token: input.flow.token }), status: 400 }

  return { html: consentPage(retry, options), status: 400 }
}
