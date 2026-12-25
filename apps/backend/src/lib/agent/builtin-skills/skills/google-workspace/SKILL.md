---
name: google-workspace
description: "The sender's own Gmail, Drive, Calendar, Sheets, Docs and Slides: mail, files, events, edits."
---

# google-workspace

## Session isolation

Keep CLI credentials and settings inside the current session's `HOME` (`NUPHOS_SESSION_HOME`) and respect the supplied CLI config environment variables. Do not copy another session's or the runtime owner's credentials. Without `NUPHOS_SESSION_HOME`, CLI defaults may use shared runtime configuration; be aware of the affected scope.

Gmail, Drive, Calendar, Sheets, Docs and Slides are a member's private data, not team resources. The token is
always the session owner's, and only in their own conversations: when a
teammate sends the message in someone else's session, the handout answers 403
`personal_credential_owner_only`; tell them to ask from a conversation they own. Read only what the request needs, and never copy mail or file
contents anywhere the member did not ask for. Sending mail, deleting, trashing,
sharing and inviting people to events are irreversible or outward-facing: do them only when the member
asked for that specific action, and never add recipients they did not name.
Gmail filters silently reroute, label, archive or delete future mail: before
creating, changing or deleting one, show the member its exact criteria and
actions and wait for them to confirm, even when they asked for a filter.

## Setup

Run once per conversation, and again on a 401 (tokens last about an hour).

Several Google accounts: `list_credentials` shows each account with its `connectionId`. When more
than one is authorized and the request does not say which, ask the user; never pick one yourself.
Pass the chosen id as `GOOGLE_CONNECTION_ID=<id>` before `setup-credentials.sh` or `composio.sh`.
A 409 `personal_credential_account_required` lists the choices.
`<teamId>` is the current team id from the session context:

```bash
bash skills/google-workspace/scripts/setup-credentials.sh <teamId> gmail          # -> ~/.google/gmail.env
bash skills/google-workspace/scripts/setup-credentials.sh <teamId> google-drive   # -> ~/.google/google-drive.env
bash skills/google-workspace/scripts/setup-credentials.sh <teamId> google-calendar  # -> ~/.google/google-calendar.env
bash skills/google-workspace/scripts/setup-credentials.sh <teamId> google-sheets    # -> ~/.google/google-sheets.env
bash skills/google-workspace/scripts/setup-credentials.sh <teamId> google-docs      # -> ~/.google/google-docs.env
bash skills/google-workspace/scripts/setup-credentials.sh <teamId> google-slides    # -> ~/.google/google-slides.env
```

They write `GMAIL_ACCESS_TOKEN` / `GOOGLE_DRIVE_ACCESS_TOKEN` /
`GOOGLE_CALENDAR_ACCESS_TOKEN` / `GOOGLE_SHEETS_ACCESS_TOKEN` /
`GOOGLE_DOCS_ACCESS_TOKEN` / `GOOGLE_SLIDES_ACCESS_TOKEN` and the account
email. Never print the token. Every shell call is a fresh process, so source the
env file in each call that uses it.

A 404 `personal_credential_not_connected` means this member has not connected
that provider through this team, and a 403 `personal_credential_not_selected`
means it is connected but not selected for this conversation. For either, ask
with `request_user_decision` (category `integration`, `credentials`
`[{provider: "personal", id: "gmail"}]`, or `google-drive` / `google-calendar` /
`google-sheets` / `google-docs` / `google-slides`),
then retry: the card connects or selects it. Never ask with `providers`
(`gcp` is a Google Cloud project, not their Google account), and do not tell
them to reconnect a connected one. A 409
`google_oauth_client_not_configured` means the team has no Google OAuth client
yet: a team administrator adds one in Team settings (guide:
https://docs.nuphos.ai/connectors/google-workspace). There is no team fallback.

A 409 `personal_credential_via_composio` means the member connected through
Composio instead: there is no token, so skip the curl recipes below and run
Composio's Gmail / Google Drive / Google Calendar / Google Sheets / Google Docs / Google Slides tools
(https://docs.composio.dev/toolkits/gmail,
https://docs.composio.dev/toolkits/googledrive,
https://docs.composio.dev/toolkits/googlecalendar,
https://docs.composio.dev/toolkits/googlesheets,
https://docs.composio.dev/toolkits/googledocs,
https://docs.composio.dev/toolkits/googleslides) through Nuphos:

```bash
bash skills/google-workspace/scripts/composio.sh <teamId> GMAIL_FETCH_EMAILS '{"query":"is:unread newer_than:2d","max_results":20}'
bash skills/google-workspace/scripts/composio.sh <teamId> GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID '{"message_id":"<id>"}'
bash skills/google-workspace/scripts/composio.sh <teamId> GMAIL_CREATE_EMAIL_DRAFT '{"recipient_email":"…","subject":"…","body":"…"}'
bash skills/google-workspace/scripts/composio.sh <teamId> GMAIL_REPLY_TO_THREAD '{"thread_id":"<id>","recipient_email":"…","message_body":"…"}'
bash skills/google-workspace/scripts/composio.sh <teamId> GMAIL_SEND_EMAIL '{"recipient_email":"…","subject":"…","body":"…"}'
bash skills/google-workspace/scripts/composio.sh <teamId> GMAIL_ADD_LABEL_TO_EMAIL '{"message_id":"<id>","remove_label_ids":["UNREAD"]}'
bash skills/google-workspace/scripts/composio.sh <teamId> GOOGLEDRIVE_FIND_FILE '{"q":"name contains '"'"'roadmap'"'"' and trashed = false"}'
bash skills/google-workspace/scripts/composio.sh <teamId> GOOGLEDRIVE_DOWNLOAD_FILE '{"fileId":"<id>","mime_type":"text/plain"}'
bash skills/google-workspace/scripts/composio.sh <teamId> GOOGLECALENDAR_LIST_CALENDARS '{}'
bash skills/google-workspace/scripts/composio.sh <teamId> GOOGLECALENDAR_EVENTS_LIST '{"calendarId":"primary"}'
bash skills/google-workspace/scripts/composio.sh <teamId> GOOGLECALENDAR_FREE_BUSY_QUERY '{"timeMin":"2026-01-01T00:00:00Z","timeMax":"2026-01-02T00:00:00Z","items":[{"id":"primary"}]}'
```

Calendar discovery, free/busy, slot-finding and settings tools (`GOOGLECALENDAR_LIST_CALENDARS`, `GOOGLECALENDAR_FREE_BUSY_QUERY`, `GOOGLECALENDAR_FIND_FREE_SLOTS`, `GOOGLECALENDAR_SETTINGS_*`) apply to Composio connections only; a team Google OAuth client requests `calendar.events` only.

`GOOGLEDRIVE_DOWNLOAD_FILE` also exports Google Docs and Sheets; `mime_type`
(`text/plain`, `text/csv`, `text/markdown`, …) picks the format and is ignored
for regular files. Composio's tool names and arguments do not match the REST
paths below, so take any other tool's exact slug and arguments from the toolkit
pages above rather than guessing; an unknown one fails with `Tool … not found`.

The body field differs by tool: `GMAIL_REPLY_TO_THREAD` takes `message_body`, while
`GMAIL_SEND_EMAIL` and `GMAIL_CREATE_EMAIL_DRAFT` take `body`. An argument a tool does not
declare is refused with a 400 that lists the accepted names, and a send or reply with no body
text and no attachment is refused with 400 `empty_mail_body`, so read the error and resend
instead of assuming the mail went out.

Each prints `{"successful":…,"data":…,"error":…}`. Only `GMAIL_*`,
`GOOGLEDRIVE_*`, `GOOGLESHEETS_*`, `GOOGLEDOCS_*`, `GOOGLESLIDES_*` and Google Calendar event tools run. Permanent mail deletion is refused (trash
instead), and so are Calendar tools that share, create, change or delete whole calendars. The same rules apply: prefer a draft (`GMAIL_CREATE_EMAIL_DRAFT`) over
`GMAIL_SEND_EMAIL` unless the member asked to send.

## Gmail

Scopes: `gmail.modify` — read, label, archive, trash, draft and send;
`gmail.settings.basic` — create, list and delete filters; `contacts.readonly` —
look up the member's contacts (People API, read only). Permanent delete is not
allowed.

```bash
source ~/.google/gmail.env
gmail() (h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM && printf 'Authorization: Bearer %s\n' "$GMAIL_ACCESS_TOKEN" >"$h" && curl -sS --fail-with-body -H "@$h" "https://gmail.googleapis.com/gmail/v1/users/me$1" "${@:2}")

gmail '/messages?q=is:unread%20newer_than:2d&maxResults=20'   # Gmail search syntax in q
gmail '/messages/<id>?format=full'                             # headers + MIME parts (base64url bodies)
gmail '/threads/<threadId>?format=metadata&metadataHeaders=Subject&metadataHeaders=From'
gmail '/messages/<id>/modify' -X POST -H 'Content-Type: application/json' \
  -d '{"removeLabelIds":["UNREAD"]}'
```

To draft or send, build an RFC 2822 message, base64url-encode it as `raw`, and
POST `/drafts` (`{"message":{"raw":…}}`) or `/messages/send` (`{"raw":…}`). For
a reply, set `In-Reply-To` and `References` from the original's `Message-ID`
and pass its `threadId`. Prefer a draft unless the member asked to send.

Filters live under `/settings/filters` (GET to list, POST
`{"criteria":…,"action":…}` to create, DELETE `/settings/filters/<id>`). Look
up contacts with the People API:
`https://people.googleapis.com/v1/people:searchContacts?query=<name>&readMask=names,emailAddresses`
(same bearer token). A connection made before these scopes were added must be
reconnected once; until then those calls return 403.

## Google Drive

Scope: `drive` — full access to the member's Drive and shared drives they can
reach.

```bash
source ~/.google/google-drive.env
drive() (h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM && printf 'Authorization: Bearer %s\n' "$GOOGLE_DRIVE_ACCESS_TOKEN" >"$h" && curl -sS --fail-with-body -H "@$h" "https://www.googleapis.com/drive/v3$1" "${@:2}")

drive "/files?q=$(python3 -c 'import urllib.parse;print(urllib.parse.quote("name contains '"'"'roadmap'"'"' and trashed = false"))')&fields=files(id,name,mimeType,modifiedTime,webViewLink)&supportsAllDrives=true&includeItemsFromAllDrives=true"
drive '/files/<id>?fields=id,name,mimeType,owners,webViewLink&supportsAllDrives=true'
drive '/files/<id>?alt=media' -o file.bin                       # binary / non-Google files
drive '/files/<id>/export?mimeType=text/plain'                  # Google Docs as text
drive '/files/<id>/export?mimeType=text/csv'                    # first sheet of a Google Sheet
```

Upload with `POST https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart`
(metadata JSON part + content part). Share with `POST /files/<id>/permissions` only
when the member asked and named who to share with.

## Google Calendar

Scope: `calendar.events` — read, create, update and delete events on calendars
the member can reach. It cannot share calendars or change their settings.

```bash
source ~/.google/google-calendar.env
gcal() (h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM && printf 'Authorization: Bearer %s\n' "$GOOGLE_CALENDAR_ACCESS_TOKEN" >"$h" && curl -sS --fail-with-body -H "@$h" "https://www.googleapis.com/calendar/v3$1" "${@:2}")

gcal "/calendars/primary/events?singleEvents=true&orderBy=startTime&timeMin=$(date -u +%Y-%m-%dT%H:%M:%SZ)&maxResults=20"
gcal '/calendars/primary/events/<eventId>'
gcal '/calendars/primary/events' -X POST -H 'Content-Type: application/json' \
  -d '{"summary":"…","start":{"dateTime":"2026-01-05T10:00:00+08:00"},"end":{"dateTime":"2026-01-05T10:30:00+08:00"}}'
```

Use the member's time zone for times. Propose the event (title, time, guests)
and create it only when the member asked; add `attendees` only for people they
named, and pass `sendUpdates=none` unless they asked to notify guests.

## Google Sheets, Docs and Slides

Scopes: `spreadsheets`, `documents` and `presentations` — read and edit the
member's own files of that type. They do not list, move or share files: use
Google Drive for that. Edits change the live file, so make only the change the
member asked for and say which file and range, paragraph or slide you touched.

```bash
source ~/.google/google-sheets.env
sheets() (h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM && printf 'Authorization: Bearer %s\n' "$GOOGLE_SHEETS_ACCESS_TOKEN" >"$h" && curl -sS --fail-with-body -H "@$h" "https://sheets.googleapis.com/v4/spreadsheets$1" "${@:2}")

sheets '/<spreadsheetId>?fields=properties.title,sheets.properties'
sheets '/<spreadsheetId>/values/Sheet1!A1:D20'
sheets '/<spreadsheetId>/values/Sheet1!A1:B2?valueInputOption=USER_ENTERED' -X PUT \
  -H 'Content-Type: application/json' -d '{"values":[["a","b"],["c","d"]]}'
```

```bash
source ~/.google/google-docs.env
gdocs() (h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM && printf 'Authorization: Bearer %s\n' "$GOOGLE_DOCS_ACCESS_TOKEN" >"$h" && curl -sS --fail-with-body -H "@$h" "https://docs.googleapis.com/v1/documents$1" "${@:2}")

gdocs '/<documentId>'
gdocs '/<documentId>:batchUpdate' -X POST -H 'Content-Type: application/json' \
  -d '{"requests":[{"insertText":{"location":{"index":1},"text":"…"}}]}'
```

```bash
source ~/.google/google-slides.env
slides() (h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM && printf 'Authorization: Bearer %s\n' "$GOOGLE_SLIDES_ACCESS_TOKEN" >"$h" && curl -sS --fail-with-body -H "@$h" "https://slides.googleapis.com/v1/presentations$1" "${@:2}")

slides '/<presentationId>'
slides '/<presentationId>:batchUpdate' -X POST -H 'Content-Type: application/json' \
  -d '{"requests":[{"createSlide":{}}]}'
```

The file id is the long part of its URL (`/d/<id>/`).

Creating a file or inserting text is not idempotent. If a call fails or returns
no id, look for the file or read it back before you retry, or you leave a
duplicate file or doubled text behind.
