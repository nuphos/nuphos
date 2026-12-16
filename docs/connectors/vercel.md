# Vercel

Vercel connections use Vercel OAuth, with the grant held by Composio. Nuphos stores the
connected-account identifier, the Vercel user id and handle, and the authorizing
member. It never stores or hands out the token, and the Composio API key stays
on the backend. Agents can inspect and manage projects, deployments, logs,
domains, environment variables (write-only), WAF rules, and Blob stores within
the scopes granted to the Vercel OAuth app, while secret-reading and grant-level
tools stay blocked on the backend.

## Server configuration

Set `NUPHOS_COMPOSIO_API_KEY` to a Composio project's API key. That turns on
every Composio connector, Vercel included; there is no separate Vercel switch.
Composio has no managed Vercel OAuth app, so the deployment brings its own:

1. Create a Vercel integration in the Integrations Console with the Redirect URL
   `https://backend.composio.dev/api/v1/auth-apps/add` and the Read (or Read &
   Write) scopes you want agents to use for projects, deployments, domains,
   environment variables, storage and team metadata.
2. In the Composio project, create a Vercel auth config with the OAuth2 scheme
   and your own developer credentials: the integration's client ID, client
   secret and URL slug.

The backend uses the project's oldest custom Vercel OAuth auth config and never
creates one. Without the key, connecting returns `vercel_not_configured`; without
the auth config, `composio_auth_config_missing`.

The backend needs a public HTTPS origin, resolved like the other OAuth
connectors: `NUPHOS_PUBLIC_BACKEND_URL`, or `NUPHOS_BACKEND_URL` when that is
public. The Connect Link returns to `<origin>/vercel-app/setup?state=…`, which
reads the connected Vercel account and then opens the `nuphos://vercel-callback`
application link. Completion requires the initiating administrator's
authenticated session and a one-time code, the same deferred completion Trello
uses. A pending authorization expires after 10 minutes.

## Connecting and using an account

A team administrator chooses **Vercel** under **Cloud** in Add connector,
clicks **Authorize Vercel** and approves the integration on Vercel, choosing the
personal account or team it may access. Composio stores the grant, never Nuphos.
Each authorization adds its own binding, labeled with the Vercel username and
the connect date, because one Vercel user can install the integration into
several scopes and Nuphos cannot read which one a grant belongs to. After
connecting again to replace a revoked or read-only grant, remove the old
binding; it keeps failing, with `403 vercel_reconnect_required` when Vercel
rejects its token, or with `503 vercel_tool_failed` once the integration was
uninstalled on Vercel.

The binding starts with an allow-list containing only the authorizing member.
Administrators can change the list in the connector's access editor. An allowed
member must also select the binding in the agent's credential picker; new
sessions leave Vercel unselected.

The built-in `vercel` skill calls the session-scoped execute route
`POST /agent-sessions/:sessionId/teams/:teamId/vercel-integrations/:id/execute`
through `skills/vercel/scripts/composio.sh`. On every call the backend checks the
access list and the conversation's selection, resolves the saved connected
account itself (the caller cannot supply an identity), and checks ACTIVE status,
user, toolkit and auth config before running a tool pinned to `20261118_00`.

### Security policy

Any valid `VERCEL_*` tool in the pinned toolkit (`20261118_00`) is forwarded,
with Vercel enforcing the OAuth grant's scopes, except for three server-blocked
categories that return `403 vercel_tool_not_allowed` before any Composio call:

- **Environment variable reads/pulls** (`VERCEL_GET_PROJECT_ENV`,
  `VERCEL_GET_SHARED_ENV_VAR`, `VERCEL_GET_SHARED_ENV_VARIABLES`,
  `VERCEL_FILTER_PROJECT_ENVS`, `VERCEL_LIST_ENV_VARIABLES`,
  `VERCEL_PULL_ENVIRONMENT_VARIABLES`) — prevents secret exfiltration while
  still allowing write tools (`VERCEL_ADD_ENVIRONMENT_VARIABLE`,
  `VERCEL_EDIT_PROJECT_ENV`, `VERCEL_DELETE_PROJECT_ENV`) and custom
  environment metadata (`VERCEL_GET_CUSTOM_ENVIRONMENT`).
- **Token / OAuth / secret tools** (any tool matching `OAUTH`, `TOKEN`, or
  `SECRET`, such as `VERCEL_CREATE_AUTH_TOKEN`, `VERCEL_DELETE_AUTH_TOKEN`,
  `VERCEL_CREATE_EDGE_CONFIG_TOKEN`) — prevents minting or exposing bearer
  tokens outside Nuphos.
- **Account and integration deletion** (`VERCEL_REQUEST_DELETE_USER`,
  `VERCEL_DELETE_CONFIGURATION`).

Invalid tool slugs outside `^VERCEL_[A-Z0-9_]{1,100}$` are rejected with
`400 vercel_invalid_tool`.

### Vercel Blob storage

Composio's Vercel toolkit includes Blob store lifecycle tools
(`VERCEL_CREATE_BLOB_STORE`, `VERCEL_CONNECT_BLOB_STORE`,
`VERCEL_GET_STORAGE_STORE`, `VERCEL_DELETE_STORAGE_STORES_BLOB_BY_ID`), which
can create stores and wire `BLOB_READ_WRITE_TOKEN` into a project's
environments. Data-plane Blob object uploads (`blob.vercel-storage.com`) use
that store-scoped token rather than the Vercel OAuth API and are not part of
the Composio toolkit; keep a store-scoped token in Nuphos Vault if direct
script/CLI uploads are needed.

## Disconnect and failures

Disconnect removes the Nuphos binding, then deletes its Composio connection on a
best-effort basis. It does not uninstall the integration in Vercel; remove it
there if that is also required.

Missing configuration, declined or expired authorization, inactive accounts,
access-list denial and missing session selection fail closed. When Composio
reports an unsuccessful tool result, the route raises `502 vercel_tool_failed`
with a generic message and the Composio log id when available, and the backend
answers it as `503` like every upstream 502. A tool result carrying HTTP 401
instead returns `403 vercel_reconnect_required`. Some Composio HTTP 4xx
responses can include Composio's error message.

Tool results can contain secrets, such as deployment environment variables
printed in build or runtime logs. Treat agent transcripts that read logs as
sensitive.

## References

- [Composio Vercel toolkit](https://docs.composio.dev/toolkits/vercel)
- [Connected-account management](https://docs.composio.dev/docs/auth-configuration/connected-accounts)
- [Vercel REST API](https://vercel.com/docs/rest-api)
