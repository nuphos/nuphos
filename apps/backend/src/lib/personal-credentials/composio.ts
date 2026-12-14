// Gmail, Google Drive, Google Calendar, Sheets, Docs and Slides through Composio-managed auth, for
// teams that have not added their own Google OAuth client, and Outlook, OneDrive and
// Microsoft Teams, which only connect this way. Composio holds the Google grant;
// Nuphos keeps only the connected account id and runs tools through it with
// its own server-side API key. https://docs.composio.dev/docs/authenticating-users
import { composioAuthConfigId, composioRequest as call } from '@/lib/composio'
import { AppError } from '@/lib/errors'
import { personalCredentialPendingOAuth } from '@/models'

import { USERINFO_EMAIL, proxyGoogleUserinfo } from './composio-userinfo'
import { MICROSOFT_PROFILE, isMicrosoftProvider, microsoftToolProvider } from './microsoft'

import type { GoogleProvider } from './google'
import type { MicrosoftProvider, ProfileTool } from './microsoft'
import type { PersonalCredentialPendingOAuth } from '@/models'

/** A provider whose account runs through Composio: Google without a team client, and Microsoft. */
export type ComposioProvider = GoogleProvider | MicrosoftProvider

const PROFILE: Record<ComposioProvider, ProfileTool> = {
  gmail: {
    toolkit: 'gmail',
    tool: 'GMAIL_GET_PROFILE',
    email: (d) => (d as { emailAddress?: unknown }).emailAddress,
  },
  'google-drive': {
    toolkit: 'googledrive',
    tool: 'GOOGLEDRIVE_GET_ABOUT',
    email: (d) => (d as { user?: { emailAddress?: unknown } }).user?.emailAddress,
  },
  'google-calendar': {
    toolkit: 'googlecalendar',
    tool: 'GOOGLECALENDAR_GET_CURRENT_USER',
    email: USERINFO_EMAIL,
  },
  // These toolkits have no profile tool; their managed config requests userinfo.email.
  'google-sheets': { toolkit: 'googlesheets', tool: null, email: USERINFO_EMAIL },
  'google-docs': { toolkit: 'googledocs', tool: null, email: USERINFO_EMAIL },
  'google-slides': { toolkit: 'googleslides', tool: null, email: USERINFO_EMAIL },
  ...MICROSOFT_PROFILE,
}

// The managed Gmail config uses Composio's default scopes, which include full
// https://mail.google.com/ and so could permanently delete mail. A team-client
// grant (gmail.modify) cannot, so these tools are refused here to keep the same
// reach: trash instead. Drive is full `drive` on both paths, which can delete
// files and empty the trash, so Drive keeps those tools.
//
// The managed Sheets, Docs and Slides configs request full `drive` next to their own
// file-type scope (checked on Composio's auth configs for each toolkit), so they can
// list, move and share files, which a team-client grant (`spreadsheets`, `documents`
// or `presentations` only) cannot. That is accepted: it is the same `drive` reach the
// Drive toolkit already has here, and the toolkits' own tools (find a spreadsheet,
// copy a document) need it, so they are not narrowed to an allowlist.
const BLOCKED = new Set([
  'GMAIL_DELETE_MESSAGE',
  'GMAIL_DELETE_THREAD',
  'GMAIL_BATCH_DELETE_MESSAGES',
])

// The managed Calendar config uses Composio's default scopes, which can also share,
// create and delete whole calendars. A team-client grant is calendar.events only,
// so here only event tools run, plus the profile and clock tools.
const CALENDAR_TOOLS = new Set([
  'GOOGLECALENDAR_BATCH_EVENTS',
  'GOOGLECALENDAR_CREATE_EVENT',
  'GOOGLECALENDAR_DELETE_EVENT',
  'GOOGLECALENDAR_EVENTS_GET',
  'GOOGLECALENDAR_EVENTS_IMPORT',
  'GOOGLECALENDAR_EVENTS_INSTANCES',
  'GOOGLECALENDAR_EVENTS_LIST',
  'GOOGLECALENDAR_EVENTS_MOVE',
  'GOOGLECALENDAR_FIND_EVENT',
  'GOOGLECALENDAR_GET_CURRENT_DATE_TIME',
  'GOOGLECALENDAR_GET_CURRENT_USER',
  'GOOGLECALENDAR_PATCH_EVENT',
  'GOOGLECALENDAR_QUICK_ADD',
  'GOOGLECALENDAR_REMOVE_ATTENDEE',
  'GOOGLECALENDAR_SYNC_EVENTS',
  'GOOGLECALENDAR_UPDATE_EVENT',
])

/** The toolkit an agent's tool belongs to, so it can only use the member's own connection for it. */
export function composioToolProvider(tool: string): ComposioProvider | null {
  if (BLOCKED.has(tool)) return null
  if (/^(OUTLOOK|ONE_DRIVE|MICROSOFT_TEAMS)_/u.test(tool)) return microsoftToolProvider(tool)
  if (/^GMAIL_[A-Z0-9_]+$/u.test(tool)) return 'gmail'
  if (/^GOOGLEDRIVE_[A-Z0-9_]+$/u.test(tool)) return 'google-drive'
  // Trigger slugs are not tools: they fail at Composio, so keep them off this route.
  if (tool.endsWith('_TRIGGER')) return null
  if (/^GOOGLESHEETS_[A-Z0-9_]+$/u.test(tool)) return 'google-sheets'
  if (/^GOOGLEDOCS_[A-Z0-9_]+$/u.test(tool)) return 'google-docs'
  if (/^GOOGLESLIDES_[A-Z0-9_]+$/u.test(tool)) return 'google-slides'
  if (CALENDAR_TOOLS.has(tool)) return 'google-calendar'

  return null
}

/** Connected accounts are per Nuphos team and member, like the team-client grants. */
export const composioUserId = (teamId: string, userId: string) => `${teamId}:${userId}`

/** A Connect Link for the member; Composio returns to callbackUrl when they finish. */
export async function createComposioLink(args: {
  provider: ComposioProvider
  composioUserId: string
  callbackUrl: string
}): Promise<{ redirectUrl: string; connectedAccountId: string }> {
  const res = await call<{ redirect_url: string; connected_account_id: string }>(
    'POST',
    '/connected_accounts/link',
    {
      auth_config_id: await composioAuthConfigId(PROFILE[args.provider].toolkit),
      user_id: args.composioUserId,
      callback_url: args.callbackUrl,
    },
  )

  return { redirectUrl: res.redirect_url, connectedAccountId: res.connected_account_id }
}

export type ComposioResult = { successful: boolean; data: unknown; error: string | null }

// Composio drops an argument a tool does not declare and still reports success, so a
// misnamed field (`body` for GMAIL_REPLY_TO_THREAD, which takes `message_body`) sent an empty mail.
// Every tool's declared arguments come from its own schema, fetched once per process.
const declaredArguments = new Map<string, Promise<Set<string> | null>>()

function toolArguments(tool: string): Promise<Set<string> | null> {
  let known = declaredArguments.get(tool)

  if (!known) {
    known = call<{ input_parameters?: { properties?: Record<string, unknown> } }>(
      'GET',
      `/tools/${tool}`,
    ).then((res) =>
      res.input_parameters?.properties
        ? new Set(Object.keys(res.input_parameters.properties))
        : null,
    )
    // A failed lookup is not remembered, and does not block the run: execute reports its own error.
    known.catch(() => declaredArguments.delete(tool))
    declaredArguments.set(tool, known)
  }

  return known.catch(() => null)
}

// Outgoing mail with no text in its body field is never sent as a success.
const MAIL_BODY: Record<string, string> = {
  GMAIL_SEND_EMAIL: 'body',
  GMAIL_REPLY_TO_THREAD: 'message_body',
}

export async function executeComposioTool(args: {
  tool: string
  connectedAccountId: string
  composioUserId: string
  arguments: Record<string, unknown>
}): Promise<ComposioResult> {
  const declared = await toolArguments(args.tool)
  const unknown = declared ? Object.keys(args.arguments).filter((k) => !declared.has(k)) : []

  if (declared && unknown.length > 0) {
    throw new AppError(
      400,
      'unknown_tool_arguments',
      `${args.tool} does not take ${unknown.join(', ')}; it takes ${[...declared].join(', ')}`,
    )
  }
  const bodyField = MAIL_BODY[args.tool]
  const text = bodyField ? args.arguments[bodyField] : undefined

  if (bodyField && !args.arguments.attachment && (typeof text !== 'string' || !text.trim())) {
    throw new AppError(400, 'empty_mail_body', `${args.tool} needs a non-empty ${bodyField}`)
  }

  return call<ComposioResult>('POST', `/tools/execute/${args.tool}`, {
    connected_account_id: args.connectedAccountId,
    user_id: args.composioUserId,
    arguments: args.arguments,
    version: 'latest',
  })
}

/** Whether the member finished connecting, and the Google account they connected. */
export async function composioConnection(
  provider: ComposioProvider,
  connectedAccountId: string,
  composioUserId: string,
): Promise<{ login: string } | null> {
  const account = await call<{ status?: string }>(
    'GET',
    `/connected_accounts/${encodeURIComponent(connectedAccountId)}`,
  )

  if (account.status !== 'ACTIVE') return null
  const source = PROFILE[provider]
  const profile = await (
    source.tool
      ? executeComposioTool({
          tool: source.tool,
          connectedAccountId,
          composioUserId,
          arguments: {},
        })
      : proxyGoogleUserinfo(connectedAccountId, composioUserId)
  ).catch(() => null)
  const email = profile?.successful ? source.email(profile.data) : null

  return {
    login:
      typeof email === 'string' && email
        ? email
        : isMicrosoftProvider(provider)
          ? 'Microsoft account'
          : 'Google account',
  }
}

/**
 * Deletes the connection, which stops it working at once. Not revoked at
 * Google: Composio's managed app is one Google client, so a revoke would also
 * end the member's other Composio connections, here and in other products.
 */
export async function deleteComposioAccount(connectedAccountId: string): Promise<void> {
  try {
    await call('DELETE', `/connected_accounts/${encodeURIComponent(connectedAccountId)}`)
  } catch (error) {
    const status =
      error instanceof AppError
        ? (error.details as { upstreamStatus?: number } | undefined)?.upstreamStatus
        : undefined

    if (status !== 404) throw error
  }
}

/** Starts connecting through a Connect Link, remembering the account it creates. */
export async function startComposioConnection(args: {
  provider: ComposioProvider
  userId: string
  teamId: string
  state: string
  redirectUri: string
  expiresAt: Date
}): Promise<{ authorizeUrl: string; state: string }> {
  const link = await createComposioLink({
    provider: args.provider,
    composioUserId: composioUserId(args.teamId, args.userId),
    callbackUrl: `${args.redirectUri}?state=${args.state}`,
  })

  await personalCredentialPendingOAuth().insertOne({
    _id: args.state,
    userId: args.userId,
    provider: args.provider,
    teamId: args.teamId,
    composioAccountId: link.connectedAccountId,
    expiresAt: args.expiresAt,
  })

  return { state: args.state, authorizeUrl: link.redirectUrl }
}

/**
 * The connection to stage once the member returns. Its account id comes from
 * the flow's start, never the callback URL, and Composio must report it active.
 */
export async function stagedComposioConnection(
  provider: ComposioProvider,
  accountId: string,
  pending: { userId: string; teamId: string },
  teamName: string,
): Promise<NonNullable<PersonalCredentialPendingOAuth['staged']>> {
  const { teamId } = pending
  const connection = await composioConnection(
    provider,
    accountId,
    composioUserId(teamId, pending.userId),
  )

  if (!connection) {
    throw new AppError(400, 'composio_not_connected', 'The account was not connected')
  }

  return {
    providerUserId: accountId,
    login: connection.login,
    teamId,
    workspaceName: teamName,
    composioAccountId: accountId,
    encryptedRefreshToken: null,
    accessTokenExpiresAt: null,
  }
}
