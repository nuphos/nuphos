import { describe, expect, test } from 'bun:test'

import { composioToolProvider } from './composio'
import {
  isMicrosoftProvider,
  microsoftEmail,
  microsoftToolProvider,
  onedriveOwnerEmail,
} from './microsoft'

describe('microsoftToolProvider', () => {
  test('routes each tool to the connection that owns it', () => {
    expect(microsoftToolProvider('OUTLOOK_SEND_EMAIL')).toBe('outlook')
    expect(microsoftToolProvider('OUTLOOK_LIST_EVENTS')).toBe('outlook-calendar')
    expect(microsoftToolProvider('ONE_DRIVE_ONEDRIVE_FIND_FILE')).toBe('onedrive')
    expect(microsoftToolProvider('MICROSOFT_TEAMS_TEAMS_LIST')).toBe('microsoft-teams')
  })

  test('refuses permanent deletes, sharing, calendar management and team administration', () => {
    for (const tool of [
      'OUTLOOK_DELETE_MESSAGE_PERMANENTLY_FROM_FOLDER',
      'OUTLOOK_CREATE_MAIL_FOLDER_MESSAGE_RULE',
      'OUTLOOK_CREATE_CALENDAR_PERMISSION',
      'OUTLOOK_DELETE_CALENDAR',
      'ONE_DRIVE_DELETE_ITEM_PERMANENTLY',
      'ONE_DRIVE_CREATE_LINK',
      'ONE_DRIVE_INVITE_USER_TO_ITEM',
      'MICROSOFT_TEAMS_DELETE_TEAM',
      'MICROSOFT_TEAMS_ADD_TEAM_MEMBER',
    ]) {
      expect(microsoftToolProvider(tool)).toBeNull()
      expect(composioToolProvider(tool)).toBeNull()
    }
  })

  test('keeps the profile tool on the mail connection', () => {
    expect(microsoftToolProvider('OUTLOOK_GET_PROFILE')).toBe('outlook')
  })

  test('allows curated everyday tools across Google Calendar and Microsoft 365', () => {
    expect(composioToolProvider('GMAIL_FETCH_EMAILS')).toBe('gmail')
    expect(composioToolProvider('GMAIL_DELETE_MESSAGE')).toBeNull()
    for (const tool of [
      'GOOGLECALENDAR_EVENTS_LIST',
      'GOOGLECALENDAR_LIST_CALENDARS',
      'GOOGLECALENDAR_FREE_BUSY_QUERY',
      'GOOGLECALENDAR_FIND_FREE_SLOTS',
      'GOOGLECALENDAR_EVENTS_LIST_ALL_CALENDARS',
      'GOOGLECALENDAR_SETTINGS_GET',
    ]) {
      expect(composioToolProvider(tool)).toBe('google-calendar')
    }
    for (const blocked of [
      'GOOGLECALENDAR_ACL_INSERT',
      'GOOGLECALENDAR_CALENDARS_DELETE',
      'GOOGLECALENDAR_CLEAR_CALENDAR',
      'GOOGLECALENDAR_CREATE_CALENDAR',
      'GOOGLECALENDAR_EVENTS_WATCH',
    ]) {
      expect(composioToolProvider(blocked)).toBeNull()
    }
    expect(microsoftToolProvider('OUTLOOK_COUNT_MESSAGES')).toBe('outlook')
    expect(microsoftToolProvider('OUTLOOK_UPDATE_MAIL_FOLDER')).toBe('outlook')
    expect(microsoftToolProvider('OUTLOOK_FIND_MEETING_TIMES')).toBe('outlook-calendar')
    expect(microsoftToolProvider('OUTLOOK_LIST_EVENT_ATTACHMENTS')).toBe('outlook-calendar')
    expect(microsoftToolProvider('ONE_DRIVE_UPDATE_FILE_CONTENT')).toBe('onedrive')
    expect(microsoftToolProvider('ONE_DRIVE_UPDATE_WORKBOOK_RANGE')).toBe('onedrive')
    expect(microsoftToolProvider('ONE_DRIVE_GET_ITEM_VERSIONS')).toBe('onedrive')
    expect(microsoftToolProvider('MICROSOFT_TEAMS_UPDATE_CHAT_MESSAGE')).toBe('microsoft-teams')
    expect(microsoftToolProvider('MICROSOFT_TEAMS_SET_CHAT_MESSAGE_REACTION')).toBe(
      'microsoft-teams',
    )
    expect(microsoftToolProvider('MICROSOFT_TEAMS_LIST_MEETING_TRANSCRIPTS')).toBe(
      'microsoft-teams',
    )
    expect(microsoftToolProvider('MICROSOFT_TEAMS_LIST_TEAM_MEMBERS')).toBe('microsoft-teams')
    expect(microsoftToolProvider('OUTLOOK_DELETE_CONTACT_PERMANENTLY')).toBeNull()
    expect(microsoftToolProvider('OUTLOOK_CREATE_CALENDAR')).toBeNull()
    expect(microsoftToolProvider('MICROSOFT_TEAMS_TEAMS_CREATE_CHANNEL')).toBeNull()
    expect(microsoftToolProvider('MICROSOFT_TEAMS_UPDATE_ONLINE_MEETING')).toBeNull()
  })

  test('names the Microsoft providers', () => {
    expect(isMicrosoftProvider('outlook-calendar')).toBe(true)
    expect(isMicrosoftProvider('gmail')).toBe(false)
  })
})

describe('microsoftEmail', () => {
  test('reads the mailbox address from the Graph /me object Composio returns', () => {
    expect(
      microsoftEmail({
        '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#users/$entity',
        displayName: 'Alice',
        mail: 'alice@contoso.test',
        userPrincipalName: 'alice_upn@contoso.test',
      }),
    ).toBe('alice@contoso.test')
  })

  test('falls back to the userPrincipalName when there is no mailbox address', () => {
    expect(microsoftEmail({ mail: null, userPrincipalName: 'alice_upn@contoso.test' })).toBe(
      'alice_upn@contoso.test',
    )
    expect(microsoftEmail({ userPrincipalName: 'alice_upn@contoso.test' })).toBe(
      'alice_upn@contoso.test',
    )
  })

  test('has nothing to record when the profile is empty', () => {
    expect(microsoftEmail({})).toBeUndefined()
    expect(microsoftEmail(undefined)).toBeUndefined()
  })
})

describe('onedriveOwnerEmail', () => {
  test('reads the owner of the first drive from the drives list', () => {
    expect(
      onedriveOwnerEmail({
        value: [{ owner: { user: { displayName: 'Alice', email: 'alice@outlook.test' } } }],
        next_page_token: null,
      }),
    ).toBe('alice@outlook.test')
  })

  test('is undefined without drives', () => {
    expect(onedriveOwnerEmail({ value: [] })).toBeUndefined()
    expect(onedriveOwnerEmail(undefined)).toBeUndefined()
  })

  test('the broken ONE_DRIVE_GET_USER is no longer offered to agents', () => {
    expect(microsoftToolProvider('ONE_DRIVE_GET_USER')).toBeNull()
    expect(microsoftToolProvider('ONE_DRIVE_LIST_DRIVES')).toBe('onedrive')
  })
})
