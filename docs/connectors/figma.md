# Figma

Figma connections use Composio-managed OAuth2, like Trello. Nuphos stores the
connected-account identifier, the Figma user id and handle, and the authorizing
member. It never stores or hands out a Figma token, and the Composio API key
stays on the backend. Agents read file structure, nodes, rendered images and
comments, and can write in a file's comment thread. They cannot change a design:
Figma's REST API has no endpoint that edits canvas content, so no allow-list
here could reach a frame or a text layer.

## Why not Figma's MCP servers

- Figma's remote MCP server only accepts clients on Figma's allowlist, so a
  self-hosted Nuphos backend cannot register as one. It is also the only way to
  edit a design through an API, and it authorizes interactively per client, which
  the backend's static-header MCP proxy cannot carry.
- The Dev Mode MCP server runs inside the Figma desktop app on `localhost`. A
  sandboxed or remote agent runtime cannot reach it, and it needs the desktop
  app open with a Dev or Full seat.

Composio's managed Figma app works from any runtime and needs no per-deployment
Figma app registration.

## Server configuration

Set `NUPHOS_COMPOSIO_API_KEY` to a Composio project's API key. That turns on
every Composio connector, Figma included; there is no separate Figma switch.
The backend uses the project's oldest Composio-managed Figma auth config, and
creates one when the project has none. Without the key, connecting returns
`figma_not_configured`.

The backend needs a public HTTPS origin, resolved like the other OAuth
connectors: `NUPHOS_PUBLIC_BACKEND_URL`, or `NUPHOS_BACKEND_URL` when that is
public. The Connect Link returns to `<origin>/figma-app/setup?state=…`, which
reads the authorized Figma user and then opens the `nuphos://figma-callback`
application link. Completion requires the initiating administrator's
authenticated session and a one-time code, the same deferred completion Trello
uses. A pending authorization expires after 10 minutes.

## Connecting and using an account

A team administrator chooses **Figma** under **Design** in Add connector, clicks **Authorize
Figma** and approves Composio's hosted consent screen. Reconnecting the same
Figma account as the same member updates the existing binding instead of
adding a second one.

Figma keeps one token per app and user. Approving the app again revokes the
earlier token, even when that later attempt is cancelled before it completes, and
Composio still reports the old connection as ACTIVE. Calls through the old
binding then fail with `403 figma_reconnect_required` until it is reconnected.
If a second Nuphos member authorizes the same Figma account, this invalidates
the first member's connection.
Cancelling or timing out an attempt deletes its Composio connection, including
one whose browser step already finished.

The grant can open every file the authorizing member can open, so the binding
starts with an allow-list containing only that member. Administrators can change
the list in the connector's access editor. An allowed member must also select
the binding in the agent's credential picker; new sessions leave Figma
unselected.

The built-in `figma` skill calls the session-scoped execute route
`POST /agent-sessions/:sessionId/teams/:teamId/figma-integrations/:id/execute`
through `skills/figma/scripts/composio.sh`. On every call the backend checks the
access list and the conversation's selection, resolves the saved connected
account itself (the caller cannot supply an identity), and checks ACTIVE status,
user, toolkit and auth config before running a tool pinned to `20261101_00`.

Only these tools are forwarded, with strict argument schemas:

| Tool                                | Purpose                                |
| ----------------------------------- | -------------------------------------- |
| `FIGMA_GET_CURRENT_USER`            | The connected Figma account            |
| `FIGMA_GET_FILE_METADATA`           | File name, owner, last modified        |
| `FIGMA_GET_FILE_JSON`               | Document tree (`depth` defaults to 2)  |
| `FIGMA_GET_FILE_NODES`              | Specific nodes by id                   |
| `FIGMA_RENDER_IMAGES_OF_FILE_NODES` | Temporary PNG/JPG/SVG/PDF render links |
| `FIGMA_GET_COMMENTS_IN_A_FILE`      | File comments                          |
| `FIGMA_ADD_A_COMMENT_TO_A_FILE`     | Post a comment or reply, pinned or not |
| `FIGMA_DELETE_A_COMMENT`            | Delete a comment this account wrote    |
| `FIGMA_ADD_A_REACTION_TO_A_COMMENT` | React to a comment                     |
| `FIGMA_DELETE_A_REACTION`           | Remove one of its own reactions        |

Every other Figma tool is refused with `figma_tool_not_allowed`: webhooks (the
endpoint URL would be the agent's to choose, which makes it an exfiltration
channel), variables (Enterprise-only, and one call can drop a whole collection),
dev resources and the image download tool. File keys must be bare keys, not
URLs; unknown arguments are rejected with `figma_arguments_not_allowed`. A
comment is bounded to 10,000 characters, and only point pins are forwarded, not
region pins.

Comments are written as the authorizing member, and the same gate applies as to
a read: access list, session selection, then the saved connected account. Adding
a member to the access list therefore lets their agents post and delete comments
under the authorizing member's name, so widen it the way a shared Trello board
is widened.
Composio's Figma app is Composio-managed, so Nuphos does not choose its OAuth
scopes. That app asks for `file_comments:write` alongside the read scopes, so a
connection made under the earlier read-only release already carries it and needs
no reconnect. If Composio ever drops the scope, Figma refuses the write and the
call fails with `502 figma_tool_failed` like any other refusal.

## Disconnect and failures

Disconnect removes the Nuphos binding, then deletes its Composio connection on a
best-effort basis. Deleting a Composio connection is distinct from revoking the
app in Figma's account settings; revoke it there if that is also required.

Missing configuration, declined or expired authorization, inactive accounts,
access-list denial and missing session selection fail closed. When Composio
reports an unsuccessful tool result, Nuphos returns `502 figma_tool_failed`
with a generic message and the Composio log id when available. For a write the
message also says not to retry automatically, since a failed comment or reaction
may still have landed in the file. An expired or
revoked Figma token instead returns `403 figma_reconnect_required`. Some
Composio HTTP 4xx responses can include Composio's error message.
Figma and Composio both rate-limit requests;
the skill stops on 429 and batches node ids instead of retrying.

## References

- [Composio Figma toolkit](https://docs.composio.dev/toolkits/figma)
- [Connected-account management](https://docs.composio.dev/docs/auth-configuration/connected-accounts)
- [Figma REST API](https://developers.figma.com/docs/rest-api/)
- [Figma rate limits](https://developers.figma.com/docs/rest-api/rate-limits/)
