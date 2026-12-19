# Canva

Canva connections use Canva OAuth through Composio's managed app, with the grant
held by Composio. Nuphos stores the connected-account identifier, the Canva user
id and display name, and the authorizing member. It never stores or hands out
the token, and the Composio API key stays on the backend. Agents can work with
designs, folders, assets, comments, exports and imports.

## What the grant allows

The connection uses Composio's default Canva scopes and does not narrow them.
They include write access: `asset:write`, `comment:write`, `design:content:write`,
`folder:write` and `folder:permission:write`, besides the read scopes. Nuphos
does not filter tools. All tools of the Composio Canva toolkit are available,
and Canva decides what each granted scope allows. An agent can therefore create
designs, move items between folders, rename or delete assets and post comments
in the connected account.

Asset uploads are not deduplicated. Each upload job adds a new asset to the
Canva library, even for a file that is already there.

## Server configuration

Set `NUPHOS_COMPOSIO_API_KEY` to a Composio project's API key. That turns on
every Composio connector, Canva included; there is no separate Canva switch.
Composio manages the Canva OAuth app, so no Canva developer setup is needed. The
backend uses the project's Composio-managed Canva auth config and creates one on
first use when the project has none. Without the key, connecting returns
`canva_not_configured`.

The backend needs a public HTTPS origin, resolved like the other OAuth
connectors: `NUPHOS_PUBLIC_BACKEND_URL`, or `NUPHOS_BACKEND_URL` when that is
public. The Connect Link returns to `<origin>/canva-app/setup?state=…`, which
reads the connected Canva account and then opens the `nuphos://canva-callback`
application link. Completion requires the initiating administrator's
authenticated session and a one-time code, the same deferred completion Trello
uses. A pending authorization expires after 10 minutes.

## Connecting and using an account

A team administrator chooses **Canva** under **Design** in Add connector,
clicks **Authorize Canva** and approves the requested permissions on Canva.
Composio stores the grant, never Nuphos. Each authorization adds its own
binding, labeled with the Canva display name. After connecting again to replace
a revoked grant, remove the old binding.

If the grant is revoked in Canva, Composio keeps listing the connection as
`ACTIVE`. The next tool call fails with Canva's `401 revoked_access_token`, and
Nuphos answers `403 canva_reconnect_required`. Only connecting Canva again
recovers; disconnecting the old binding also deletes its Composio connection.

The binding starts as the authorizing member's personal connector, unless the
connect request shares it with the team. Only that member can switch it between
personal and shared. A member who can use it
must also select the binding in the agent's credential picker; new
sessions leave Canva unselected.

The built-in `canva` skill calls the session-scoped execute route
`POST /agent-sessions/:sessionId/teams/:teamId/canva-integrations/:id/execute`
through `skills/canva/scripts/composio.sh`. On every call the backend checks the
access list and the conversation's selection, resolves the saved connected
account itself (the caller cannot supply an identity), and checks ACTIVE status,
user, toolkit and auth config. It then runs the tool in a Composio tool-router
session pinned to that connected account. The backend keeps one session per
connected account and creates it again when Composio no longer has it.

Tool names must be `CANVA_…` slugs; anything else is refused with
`canva_invalid_tool`. Tools whose name contains `OAUTH` or `TOKEN` (for example
`CANVA_REVOKE_OAUTH_TOKENS`) act on the shared grant itself and are refused with
`403 canva_tool_not_allowed` before any Composio request.

## Disconnect and failures

Disconnect removes the Nuphos binding, then deletes its Composio connection on a
best-effort basis. It does not remove the app from the Canva account; remove it
there if that is also required.

Missing configuration, declined or expired authorization, inactive accounts,
access-list denial and missing session selection fail closed. When a tool result
is not `completed`, the route raises `502 canva_tool_failed` with a generic
message and the Composio log id when available, and the backend answers it as
`503` like every upstream 502.

## References

- [Composio Canva toolkit](https://docs.composio.dev/toolkits/canva)
- [Composio tool router sessions](https://docs.composio.dev/docs/tool-router/overview)
- [Canva Connect API](https://www.canva.dev/docs/connect/)
