// Outlook mail, Outlook Calendar, OneDrive and Microsoft Teams Personal Credentials. They
// connect only through Composio-managed auth: Composio holds the Microsoft grant and Nuphos
// keeps the connected account id. Mail and Calendar share Composio's Outlook toolkit, so what
// each may run is fixed by the tool lists below rather than by the grant's scopes.
import { config } from '@/config'
import { AppError } from '@/lib/errors'
import { getTeamMembership } from '@/lib/identity'

export type MicrosoftProvider = 'outlook' | 'outlook-calendar' | 'onedrive' | 'microsoft-teams'

export const MICROSOFT_PROVIDERS: readonly MicrosoftProvider[] = [
  'outlook',
  'outlook-calendar',
  'onedrive',
  'microsoft-teams',
]

export function isMicrosoftProvider(provider: string): provider is MicrosoftProvider {
  return (MICROSOFT_PROVIDERS as readonly string[]).includes(provider)
}

/** Microsoft accounts connect through a team the member belongs to, using Composio. */
export async function microsoftTeamFor(
  userId: string,
  teamId: string | undefined,
): Promise<string> {
  if (!teamId || !(await getTeamMembership(userId, teamId))) {
    throw new AppError(403, 'forbidden', 'Connect a Microsoft account from a team you belong to')
  }
  if (!config.byos.composio.apiKey) {
    throw new AppError(
      503,
      'personal_credential_not_configured',
      'Personal Credentials for Microsoft are not configured on this server',
    )
  }

  return teamId
}

// Permanent deletes, mailbox rules, calendar sharing and management, and sending
// or forwarding on the member's behalf beyond what they asked are not offered.
const OUTLOOK_MAIL_TOOLS = new Set([
  'OUTLOOK_ADD_MAIL_ATTACHMENT',
  'OUTLOOK_BATCH_MOVE_MESSAGES',
  'OUTLOOK_BATCH_UPDATE_MESSAGES',
  'OUTLOOK_COPY_MESSAGE',
  'OUTLOOK_COUNT_MESSAGES',
  'OUTLOOK_CREATE_CONTACT',
  'OUTLOOK_CREATE_DRAFT',
  'OUTLOOK_CREATE_DRAFT_REPLY',
  'OUTLOOK_CREATE_FORWARD_DRAFT',
  'OUTLOOK_CREATE_MAIL_FOLDER',
  'OUTLOOK_CREATE_MASTER_CATEGORY',
  'OUTLOOK_CREATE_REPLY_ALL_DRAFT',
  'OUTLOOK_DELETE_CONTACT',
  'OUTLOOK_DELETE_MESSAGE',
  'OUTLOOK_DOWNLOAD_OUTLOOK_ATTACHMENT',
  'OUTLOOK_FORWARD_MESSAGE',
  'OUTLOOK_GET_MAIL_FOLDER',
  'OUTLOOK_GET_MAIL_TIPS',
  'OUTLOOK_GET_MAILBOX_SETTINGS',
  'OUTLOOK_GET_MASTER_CATEGORY',
  'OUTLOOK_GET_MESSAGE',
  'OUTLOOK_GET_PROFILE',
  'OUTLOOK_GET_USER_BY_EMAIL',
  'OUTLOOK_LIST_CONTACTS',
  'OUTLOOK_LIST_MAIL_FOLDER_MESSAGES',
  'OUTLOOK_LIST_MAIL_FOLDERS',
  'OUTLOOK_LIST_MESSAGES',
  'OUTLOOK_LIST_OUTLOOK_ATTACHMENTS',
  'OUTLOOK_MOVE_MESSAGE',
  'OUTLOOK_QUERY_EMAILS',
  'OUTLOOK_REPLY_ALL',
  'OUTLOOK_REPLY_EMAIL',
  'OUTLOOK_SEARCH_EMAILS',
  'OUTLOOK_SEARCH_MESSAGES',
  'OUTLOOK_SEARCH_PEOPLE',
  'OUTLOOK_SEND_DRAFT',
  'OUTLOOK_SEND_EMAIL',
  'OUTLOOK_UPDATE_CONTACT',
  'OUTLOOK_UPDATE_EMAIL',
  'OUTLOOK_UPDATE_MAIL_FOLDER',
  'OUTLOOK_UPDATE_MASTER_CATEGORY',
])

// Events only, like the Google Calendar tools: no calendar sharing, permissions or groups.
const OUTLOOK_CALENDAR_TOOLS = new Set([
  'OUTLOOK_ACCEPT_EVENT',
  'OUTLOOK_CALENDAR_CREATE_EVENT',
  'OUTLOOK_CANCEL_CALENDAR_EVENT',
  'OUTLOOK_CANCEL_EVENT',
  'OUTLOOK_CREATE_CALENDAR_EVENT',
  'OUTLOOK_CREATE_CALENDAR_EVENT_IN_CALENDAR',
  'OUTLOOK_DECLINE_EVENT',
  'OUTLOOK_DELETE_CALENDAR_EVENT',
  'OUTLOOK_DELETE_EVENT',
  'OUTLOOK_DISMISS_EVENT_REMINDER',
  'OUTLOOK_FIND_MEETING_TIMES',
  'OUTLOOK_GET_CALENDAR',
  'OUTLOOK_GET_CALENDAR_EVENT',
  'OUTLOOK_GET_CALENDAR_SCHEDULE',
  'OUTLOOK_GET_CALENDAR_VIEW',
  'OUTLOOK_GET_EVENT',
  'OUTLOOK_GET_EVENT_ATTACHMENT',
  'OUTLOOK_LIST_CALENDARS',
  'OUTLOOK_LIST_EVENT_ATTACHMENTS',
  'OUTLOOK_LIST_EVENT_INSTANCES',
  'OUTLOOK_LIST_EVENTS',
  'OUTLOOK_SEARCH_EVENTS',
  'OUTLOOK_SNOOZE_EVENT_REMINDER',
  'OUTLOOK_UPDATE_CALENDAR_EVENT',
  'OUTLOOK_UPDATE_CALENDAR_EVENT_IN_CALENDAR',
])

// Files only: no public links, invitations or permanent deletes.
const ONEDRIVE_TOOLS = new Set([
  'ONE_DRIVE_ADD_WORKBOOK_WORKSHEET',
  'ONE_DRIVE_COPY_ITEM',
  'ONE_DRIVE_DELETE_ITEM',
  'ONE_DRIVE_DOWNLOAD_FILE',
  'ONE_DRIVE_DOWNLOAD_FILE_BY_PATH',
  'ONE_DRIVE_DOWNLOAD_ITEM_AS_FORMAT',
  'ONE_DRIVE_GET_DRIVE',
  'ONE_DRIVE_GET_ITEM',
  'ONE_DRIVE_GET_ITEM_BY_PATH',
  'ONE_DRIVE_GET_ITEM_VERSIONS',
  'ONE_DRIVE_GET_RECENT_ITEMS',
  'ONE_DRIVE_GET_ROOT',
  'ONE_DRIVE_GET_SPECIAL_FOLDER',
  'ONE_DRIVE_GET_WORKBOOK_USED_RANGE',
  'ONE_DRIVE_LIST_DRIVES',
  'ONE_DRIVE_LIST_FOLDER_CHILDREN',
  'ONE_DRIVE_LIST_WORKBOOK_WORKSHEETS',
  'ONE_DRIVE_MOVE_ITEM',
  'ONE_DRIVE_ONEDRIVE_CREATE_FOLDER',
  'ONE_DRIVE_ONEDRIVE_CREATE_TEXT_FILE',
  'ONE_DRIVE_ONEDRIVE_FIND_FILE',
  'ONE_DRIVE_ONEDRIVE_FIND_FOLDER',
  'ONE_DRIVE_ONEDRIVE_LIST_ITEMS',
  'ONE_DRIVE_ONEDRIVE_UPLOAD_FILE',
  'ONE_DRIVE_PREVIEW_DRIVE_ITEM',
  'ONE_DRIVE_READ_WORKBOOK_RANGE',
  'ONE_DRIVE_RESTORE_DRIVE_ITEM',
  'ONE_DRIVE_RESTORE_ITEM_VERSION',
  'ONE_DRIVE_SEARCH_DRIVE_ITEMS',
  'ONE_DRIVE_SEARCH_ITEMS',
  'ONE_DRIVE_UPDATE_DRIVE_ITEM_METADATA',
  'ONE_DRIVE_UPDATE_FILE_CONTENT',
  'ONE_DRIVE_UPDATE_WORKBOOK_RANGE',
  'ONE_DRIVE_WRITE_WORKBOOK_CELL',
])

// Chats, channels and meetings: no creating or deleting teams, members or channels, and no
// tenant-wide directory, shift or schedule tools. Teams needs a work or school account.
const TEAMS_TOOLS = new Set([
  'MICROSOFT_TEAMS_CHATS_GET_ALL_CHATS',
  'MICROSOFT_TEAMS_CHATS_GET_ALL_MESSAGES',
  'MICROSOFT_TEAMS_CREATE_MEETING',
  'MICROSOFT_TEAMS_CREATE_OR_GET_ONLINE_MEETING',
  'MICROSOFT_TEAMS_GET_CHANNEL',
  'MICROSOFT_TEAMS_GET_CHANNEL_MESSAGE',
  'MICROSOFT_TEAMS_GET_CHANNEL_MESSAGE_REPLY',
  'MICROSOFT_TEAMS_GET_CHAT',
  'MICROSOFT_TEAMS_GET_CHAT_MESSAGE',
  'MICROSOFT_TEAMS_GET_MY_PROFILE',
  'MICROSOFT_TEAMS_GET_ONLINE_MEETING',
  'MICROSOFT_TEAMS_GET_PRIMARY_CHANNEL',
  'MICROSOFT_TEAMS_GET_TEAM_BY_ID',
  'MICROSOFT_TEAMS_LIST_CHANNEL_MEMBERS',
  'MICROSOFT_TEAMS_LIST_CHANNELS',
  'MICROSOFT_TEAMS_LIST_CHAT',
  'MICROSOFT_TEAMS_LIST_CHAT_MEMBERS',
  'MICROSOFT_TEAMS_LIST_MEETING_ATTENDANCE_REPORTS',
  'MICROSOFT_TEAMS_LIST_MEETING_TRANSCRIPTS',
  'MICROSOFT_TEAMS_LIST_MESSAGE_REPLIES',
  'MICROSOFT_TEAMS_LIST_ONLINE_MEETINGS',
  'MICROSOFT_TEAMS_LIST_PINNED_MESSAGES',
  'MICROSOFT_TEAMS_LIST_TEAM_MEMBERS',
  'MICROSOFT_TEAMS_LIST_USER_CHAT_MESSAGES',
  'MICROSOFT_TEAMS_LIST_USER_JOINED_TEAMS',
  'MICROSOFT_TEAMS_MARK_CHAT_READ_FOR_USER',
  'MICROSOFT_TEAMS_MARK_CHAT_UNREAD_FOR_USER',
  'MICROSOFT_TEAMS_PIN_MESSAGE',
  'MICROSOFT_TEAMS_POST_MESSAGE_REPLY',
  'MICROSOFT_TEAMS_SEARCH_MESSAGES',
  'MICROSOFT_TEAMS_SET_CHANNEL_MESSAGE_REACTION',
  'MICROSOFT_TEAMS_SET_CHAT_MESSAGE_REACTION',
  'MICROSOFT_TEAMS_TEAMS_CREATE_CHAT',
  'MICROSOFT_TEAMS_TEAMS_LIST',
  'MICROSOFT_TEAMS_TEAMS_LIST_CHANNEL_MESSAGES',
  'MICROSOFT_TEAMS_TEAMS_LIST_CHANNELS',
  'MICROSOFT_TEAMS_TEAMS_LIST_CHAT_MESSAGES',
  'MICROSOFT_TEAMS_TEAMS_POST_CHANNEL_MESSAGE',
  'MICROSOFT_TEAMS_TEAMS_POST_CHAT_MESSAGE',
  'MICROSOFT_TEAMS_TEAMS_POST_MESSAGE_REPLY',
  'MICROSOFT_TEAMS_UNPIN_MESSAGE',
  'MICROSOFT_TEAMS_UPDATE_CHANNEL_MESSAGE',
  'MICROSOFT_TEAMS_UPDATE_CHAT_MESSAGE',
  'MICROSOFT_TEAMS_UPDATE_ONLINE_MEETING',
  'MICROSOFT_TEAMS_WHO_AM_I',
])

/**
 * The Microsoft provider an agent's tool belongs to, so it can only use the member's own
 * connection for it. Outlook's profile tool is mail-only: a member with just Outlook Calendar
 * connected cannot call it.
 */
export function microsoftToolProvider(tool: string): MicrosoftProvider | null {
  if (OUTLOOK_MAIL_TOOLS.has(tool)) return 'outlook'
  if (OUTLOOK_CALENDAR_TOOLS.has(tool)) return 'outlook-calendar'
  if (ONEDRIVE_TOOLS.has(tool)) return 'onedrive'
  if (TEAMS_TOOLS.has(tool)) return 'microsoft-teams'

  return null
}

/** The tool that names a connected account, and where its email is in the answer. */
export type ProfileTool = {
  toolkit: string
  /** The toolkit's own profile tool, or null when it has none and the Google userinfo API answers instead. */
  tool: string | null
  email: (data: unknown) => unknown
}

// Composio answers the profile tools with Microsoft Graph's /me object under `data`: `mail`,
// or only `userPrincipalName` for accounts without a mailbox address.
export function microsoftEmail(data: unknown): unknown {
  const profile = (data ?? {}) as { mail?: unknown; userPrincipalName?: unknown }

  return profile.mail || profile.userPrincipalName
}

// OneDrive has no working profile tool, so the label is the owner of the member's own drive:
// `value[0].owner.user.email` of the drives list, which is the Graph /me/drives collection.
export function onedriveOwnerEmail(data: unknown): unknown {
  const drives = (data as { value?: { owner?: { user?: { email?: unknown } } }[] } | null)?.value

  return drives?.[0]?.owner?.user?.email
}

export const MICROSOFT_PROFILE: Record<MicrosoftProvider, ProfileTool> = {
  outlook: { toolkit: 'outlook', tool: 'OUTLOOK_GET_PROFILE', email: microsoftEmail },
  'outlook-calendar': { toolkit: 'outlook', tool: 'OUTLOOK_GET_PROFILE', email: microsoftEmail },
  onedrive: { toolkit: 'one_drive', tool: 'ONE_DRIVE_LIST_DRIVES', email: onedriveOwnerEmail },
  'microsoft-teams': {
    toolkit: 'microsoft_teams',
    tool: 'MICROSOFT_TEAMS_GET_MY_PROFILE',
    email: microsoftEmail,
  },
}
