---
name: microsoft-365
description: "Your own Outlook mail and calendar, OneDrive files and Teams chats."
---

# microsoft-365

## Session isolation

Keep CLI credentials and settings inside the current session's `HOME` (`NUPHOS_SESSION_HOME`) and respect the supplied CLI config environment variables. Do not copy another session's or the runtime owner's credentials.

Outlook, OneDrive and Teams are a member's private data, not team resources. They run through the session owner's own Composio connection, and only in their own conversations: when a teammate sends the message in someone else's session, the call answers 403 `personal_credential_owner_only`; tell them to ask from a conversation they own. Read only what the request needs, and never copy mail, files or chats anywhere the member did not ask for. Sending mail, posting to Teams, deleting and inviting people to events are outward-facing or hard to undo: do them only when the member asked for that specific action, and never add recipients or attendees they did not name. Prefer a draft over sending unless they asked to send.

## Setup

There is no token and no setup script: every call goes through Nuphos, which holds the connected account. `<teamId>` is the current team id from the session context.

Four connections exist, each its own credential: `outlook` (mail), `outlook-calendar`, `onedrive` and `microsoft-teams`. With several Microsoft accounts, `list_credentials` shows each with its `connectionId`. When more than one is connected and the request does not say which, ask the user; never pick one yourself. Pass the chosen id as `MICROSOFT_CONNECTION_ID=<id>` before `composio.sh`. A 409 `personal_credential_account_required` lists the choices.

A 404 `personal_credential_not_connected` means this member has not connected that provider through this team, and a 403 `personal_credential_not_selected` means it is connected but not selected for this conversation. For either, ask with `request_user_decision` (category `integration`, `credentials` `[{provider: "personal", id: "outlook"}]`, or `outlook-calendar` / `onedrive` / `microsoft-teams`): the card connects or selects it. Never ask with `providers`, and do not tell them to reconnect a connected one.

## Running a tool

```bash
bash skills/microsoft-365/scripts/composio.sh <teamId> OUTLOOK_QUERY_EMAILS '{"query":"isRead eq false","top":20}'
bash skills/microsoft-365/scripts/composio.sh <teamId> OUTLOOK_GET_MESSAGE '{"message_id":"<id>"}'
bash skills/microsoft-365/scripts/composio.sh <teamId> OUTLOOK_CREATE_DRAFT '{"subject":"…","body":"…","to_recipients":["…"]}'
bash skills/microsoft-365/scripts/composio.sh <teamId> OUTLOOK_LIST_EVENTS '{}'
bash skills/microsoft-365/scripts/composio.sh <teamId> ONE_DRIVE_ONEDRIVE_FIND_FILE '{"search_query":"roadmap"}'
bash skills/microsoft-365/scripts/composio.sh <teamId> MICROSOFT_TEAMS_TEAMS_LIST '{}'
```

The body field differs by tool: `OUTLOOK_REPLY_EMAIL` and `OUTLOOK_REPLY_ALL` take `comment`, while
`OUTLOOK_SEND_EMAIL` and `OUTLOOK_CREATE_DRAFT` take `body`. An argument a tool does not declare is
refused with a 400 that lists the accepted names, and a send or reply with no body text and no
attachment is refused with 400 `empty_mail_body`, so read the error and resend instead of assuming
the mail went out.

Each prints `{"successful":…,"data":…,"error":…}`. Composio's argument names differ from Graph's REST paths, so take each tool's exact slug and arguments from the toolkit pages (https://docs.composio.dev/toolkits/outlook, https://docs.composio.dev/toolkits/one_drive, https://docs.composio.dev/toolkits/microsoft_teams) rather than guessing; an unknown one fails with `Tool … not found`.

Only a fixed list of tools runs, and anything else answers 400 `tool_not_allowed`:

- Outlook mail: read, count, search, draft, reply, forward, send, copy, move and update messages, folders, categories and contacts (non-permanent). No mailbox rules, no permanent deletion.
- Outlook Calendar: list calendars, read/create/update/cancel/delete/respond to events, find meeting times (`OUTLOOK_FIND_MEETING_TIMES`), read event attachments, and snooze/dismiss reminders. No calendar creation, deletion, sharing or permissions.

Outlook and Outlook Calendar connect through the same Microsoft grant, which covers mail and calendar. Only the tool lists above keep Outlook Calendar scoped to events and availability: its connection does not grant calendar access alone, and it never runs a mail tool.
- OneDrive: browse, search, read, upload, create, update file content/metadata, read/write Excel workbook ranges and worksheets, inspect/restore item versions, copy, move and delete files and folders (to the recycle bin). No sharing links, invitations or permanent deletion.
- Microsoft Teams: read chats, channels, team/channel member lists, online meetings and attendance reports, and list meeting transcripts (metadata only); post/edit/react/pin messages and replies; mark chats read/unread; create online meetings. No modifying online meeting access settings, and no creating or deleting teams, channels or members.

## Accounts and consent

Teams needs a work or school account; a personal Outlook.com account can connect Outlook, Calendar and OneDrive only. In an organization, the tenant's admin may have to approve Nuphos's Microsoft app before a member can connect: a "needs admin approval" screen at connect time means ask their IT admin, not retry.
