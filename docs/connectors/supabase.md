# Supabase

Supabase connections use Composio-managed OAuth2, like Trello. Nuphos stores the
connected-account identifier, the Supabase user id and handle, and the
authorizing member. It never stores or hands out a Supabase token, and the
Composio API key stays on the backend. The connection is read-only: agents read
projects, table schemas, logs, functions, migrations and advisors, and run SQL
through Supabase's read-only endpoint.

## Server configuration

Set `NUPHOS_COMPOSIO_API_KEY` to a Composio project's API key. That turns on
every Composio connector, Supabase included; there is no separate Supabase switch.
The backend uses the project's oldest Composio-managed Supabase auth
config, and creates one when the project has none. Without the key, connecting returns `supabase_not_configured`.

The backend needs a public HTTPS origin, resolved like the other OAuth
connectors: `NUPHOS_PUBLIC_BACKEND_URL`, or `NUPHOS_BACKEND_URL` when that is
public. The Connect Link returns to `<origin>/supabase-app/setup?state=…`, which
reads the organization the grant covers and then opens the `nuphos://supabase-callback`
application link. Completion requires the initiating administrator's
authenticated session and a one-time code, the same deferred completion Trello
uses. A pending authorization expires after 10 minutes.

## Connecting and using an account

A team administrator chooses **Supabase** under **Databases** in Add
connector, clicks **Authorize Supabase** and approves Composio's hosted consent
screen. Supabase scopes the grant to the one organization picked there, so a
binding is one organization; connect again to add another. Composio's managed
Supabase app requests the `all` scope, which cannot be narrowed, so the tool
list below is what keeps the connection read-only. Reconnecting the same
organization as the same member updates the existing binding instead of adding
a second one.

The binding starts with an allow-list containing only the authorizing member.
Administrators can change the list in the connector's access editor. An allowed
member must also select the binding in the agent's credential picker; new
sessions leave Supabase unselected.

The built-in `supabase` skill calls the session-scoped execute route
`POST /agent-sessions/:sessionId/teams/:teamId/supabase-integrations/:id/execute`
through `skills/supabase/scripts/composio.sh`. On every call the backend checks the
access list and the conversation's selection, resolves the saved connected
account itself (the caller cannot supply an identity), and checks ACTIVE status,
user, toolkit and auth config before running a tool pinned to `20261116_00`.

Only these tools are forwarded, with strict argument schemas:

| Tool                                            | Purpose                            |
| ----------------------------------------------- | ---------------------------------- |
| `SUPABASE_LIST_ALL_ORGANIZATIONS`               | Organizations                      |
| `SUPABASE_LIST_ALL_PROJECTS`                    | Projects                           |
| `SUPABASE_GET_PROJECT`                          | One project                        |
| `SUPABASE_GETS_PROJECT_S_SERVICE_HEALTH_STATUS` | Service health                     |
| `SUPABASE_LIST_TABLES`                          | Tables and views                   |
| `SUPABASE_GET_TABLE_SCHEMAS`                    | Columns, indexes and relationships |
| `SUPABASE_RUN_READ_ONLY_QUERY`                  | SQL as `supabase_read_only_user`   |
| `SUPABASE_GET_PROJECT_LOGS`                     | Project logs                       |
| `SUPABASE_LIST_FUNCTIONS`                       | Edge Functions                     |
| `SUPABASE_LIST_MIGRATION_HISTORY`               | Applied migrations                 |
| `SUPABASE_GET_SECURITY_ADVISORS`                | Security lints                     |
| `SUPABASE_GET_PERFORMANCE_ADVISORS`             | Performance lints                  |

Every other Supabase tool is refused with `supabase_tool_not_allowed`,
including the read-write SQL tool and every tool that returns API keys, signing
keys or secrets. Project refs must be 20 lowercase letters; unknown arguments
are rejected with `supabase_arguments_not_allowed`.

## Disconnect and failures

Disconnect removes the Nuphos binding, then deletes its Composio connection on a
best-effort basis. Deleting a Composio connection is distinct from revoking the
app in Supabase's account settings; revoke it there if that is also required.

Missing configuration, declined or expired authorization, inactive accounts,
access-list denial and missing session selection fail closed. When Composio
reports an unsuccessful tool result, Nuphos returns `503 supabase_tool_failed`
with a generic message and the Composio log id when available. A tool result
carrying HTTP 401 instead returns `403 supabase_reconnect_required`. Some Composio
HTTP 4xx responses can include Composio's error message.

## References

- [Composio Supabase toolkit](https://docs.composio.dev/toolkits/supabase)
- [Connected-account management](https://docs.composio.dev/docs/auth-configuration/connected-accounts)
- [Supabase Management API](https://supabase.com/docs/reference/api/introduction)
