# Supabase

Supabase connections use Composio-managed OAuth2, like Trello. Nuphos stores the
connected-account identifier, the Supabase organization id and handle, the
authorizing member, and whether the binding was authorized with write access
(`writeEnabled`). It never stores or hands out a Supabase token, and the
Composio API key stays on the backend.

## Server configuration

Set `NUPHOS_COMPOSIO_API_KEY` to a Composio project's API key. That turns on
every Composio connector, Supabase included; there is no separate Supabase switch.
The backend uses the project's oldest Composio-managed Supabase auth config, and
creates one when the project has none. Without the key, connecting returns
`supabase_not_configured`.

The backend needs a public HTTPS origin, resolved like the other OAuth
connectors: `NUPHOS_PUBLIC_BACKEND_URL`, or `NUPHOS_BACKEND_URL` when that is
public. The Connect Link returns to `<origin>/supabase-app/setup?state=…`, which
reads the organization the grant covers and then opens the `nuphos://supabase-callback`
application link. Completion requires the initiating administrator's
authenticated session and a one-time code, the same deferred completion Trello
uses. A pending authorization expires after 10 minutes.

## Connecting, re-consent, and using an account

A team administrator chooses **Supabase** under **Databases** in Add connector,
clicks **Authorize Supabase** and approves Composio's hosted consent screen.
Supabase scopes the grant to the one organization picked there, so a binding is
one organization; connect again to add another. Composio's managed Supabase app
requests the `all` scope, which cannot be narrowed, so the curated tool
allow-list and per-binding `writeEnabled` flag control what an agent can call.
Reconnecting the same organization as the same member updates the existing
binding and keeps its personal or shared setting. A binding is read-only unless the
start request sends `writeConsent: true`; a reconnect without it keeps the
binding's current `writeEnabled` value.

**Existing read-only connections:** only the Desktop app's connect flow grants
writes. A binding connected anywhere else, or created before write support, does
not carry `writeEnabled: true` and stays read-only
(`403 supabase_write_not_enabled` on write calls), so existing grants never
widen silently. To enable writes, an administrator reconnects Supabase from the
Desktop app under the updated consent dialog.

The binding starts as the authorizing member's personal connector, unless the
connect request shares it with the team. Only that member can switch it between
personal and shared. A member who can use it must also select the binding in the
agent's credential picker; new sessions leave Supabase unselected.

The built-in `supabase` skill calls the session-scoped execute route
`POST /agent-sessions/:sessionId/teams/:teamId/supabase-integrations/:id/execute`
through `skills/supabase/scripts/composio.sh`. On every call the backend checks
the access list, session selection, and `writeEnabled` flag, resolves the saved
connected account itself (the caller cannot supply an identity), validates the
tool and its arguments against strict Zod schemas, and checks ACTIVE status,
user, toolkit and auth config before running a tool pinned to `20261211_00`.

### Curated tool allow-list (version `20261211_00`)

**Read tools (all bindings):** `SUPABASE_LIST_ALL_ORGANIZATIONS`,
`SUPABASE_LIST_ALL_PROJECTS`, `SUPABASE_GET_PROJECT`,
`SUPABASE_GETS_PROJECT_S_SERVICE_HEALTH_STATUS`, `SUPABASE_LIST_TABLES`,
`SUPABASE_GET_TABLE_SCHEMAS`, `SUPABASE_RUN_READ_ONLY_QUERY`,
`SUPABASE_GET_PROJECT_LOGS`, `SUPABASE_LIST_FUNCTIONS`,
`SUPABASE_GET_FUNCTION`, `SUPABASE_GET_FUNCTION_BODY`,
`SUPABASE_LIST_MIGRATION_HISTORY`, `SUPABASE_GET_MIGRATION`,
`SUPABASE_LIST_BUCKETS`, `SUPABASE_GET_STORAGE_CONFIG`,
`SUPABASE_GENERATE_TYPESCRIPT_TYPES`,
`SUPABASE_LIST_BRANCHES`, `SUPABASE_GET_SECURITY_ADVISORS`,
`SUPABASE_GET_PERFORMANCE_ADVISORS`.

**Write tools (`writeEnabled: true` bindings only):**
`SUPABASE_BETA_RUN_SQL_QUERY`, `SUPABASE_APPLY_A_MIGRATION`,
`SUPABASE_CREATE_FUNCTION`, `SUPABASE_DEPLOY_FUNCTION` (inline `file_content`
only), `SUPABASE_UPDATE_A_FUNCTION`, `SUPABASE_DELETE_FUNCTION`,
`SUPABASE_CREATE_BULK_SECRETS`, `SUPABASE_DELETE_SECRETS`,
`SUPABASE_CREATE_STORAGE_BUCKET`, `SUPABASE_UPDATE_STORAGE_BUCKET`,
`SUPABASE_LIST_STORAGE_OBJECTS`, `SUPABASE_DELETE_STORAGE_OBJECT`,
`SUPABASE_UPDATE_STORAGE_CONFIG`, `SUPABASE_UPDATE_PROJECT`,
`SUPABASE_UPDATE_PROJECT_POSTGREST_CONFIG`,
`SUPABASE_UPDATE_PROJECT_AUTH_CONFIG` (non-secret fields only).

Every other Supabase tool fails closed as a dedicated tool with
`400 supabase_tool_not_allowed`, including API keys, signing keys, legacy keys,
pgsodium keys, secret-read APIs, PostgREST config reads, project or organization
creation and deletion, bucket deletion or emptying, PITR restore, billing
addons, database password rotation, JIT/login roles, SSO/OAuth providers,
network restrictions and database webhooks. Unknown or invalid arguments are
rejected with `400 supabase_arguments_not_allowed`.

Responses from `SUPABASE_UPDATE_PROJECT_AUTH_CONFIG` are filtered on the backend
to return only non-secret settings, and `SUPABASE_CREATE_BULK_SECRETS` /
`SUPABASE_DELETE_SECRETS` return `{ updated: true }` rather than echoing raw
payloads. Those exclusions apply per dedicated tool: a write-enabled binding can
still execute arbitrary SQL (including Vault/auth tables and role statements)
and deploy Edge Functions that receive project runtime keys, so treat a
write-enabled binding as able to read project keys, Vault secrets and database
data.

## Disconnect and failures

Disconnect removes the Nuphos binding, then deletes its Composio connection on a
best-effort basis. Deleting a Composio connection is distinct from revoking the
app in Supabase's account settings; revoke it there if that is also required.

Missing configuration, declined or expired authorization, inactive accounts,
access-list denial and missing session selection fail closed. A tool result
carrying HTTP 401 returns `403 supabase_reconnect_required`. When Supabase
refuses a read tool with another 4xx, Nuphos returns that status as
`supabase_tool_failed` with the reason, after removing URLs, connection strings
and detected secrets (429 carries no reason). The rest of the Postgres message,
including `DETAIL` lines and quoted input values, passes through: the caller can
already read that data with the same tool. Other unsuccessful tool results,
including HTTP 408 and every failed write tool, return `502 supabase_tool_failed` with a
generic message and the Composio log id when available (sent as 503 on the
wire). Some Composio HTTP 4xx responses can include Composio's error message.

## References

- [Composio Supabase toolkit](https://docs.composio.dev/toolkits/supabase)
- [Connected-account management](https://docs.composio.dev/docs/auth-configuration/connected-accounts)
- [Supabase Management API](https://supabase.com/docs/reference/api/introduction)
