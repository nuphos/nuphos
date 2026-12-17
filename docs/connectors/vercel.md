# Vercel

Vercel connections use Vercel OAuth, with the grant held by Composio. Nuphos stores the
connected-account identifier, the Vercel user id and handle, the authorizing
member, and whether the binding was authorized with write access (`writeEnabled`).
It never stores or hands out the token, and the Composio API key stays on the
backend.

## Server configuration

Set `NUPHOS_COMPOSIO_API_KEY` to a Composio project's API key. That turns on
every Composio connector, Vercel included; there is no separate Vercel switch.
Composio has no managed Vercel OAuth app, so the deployment brings its own:

1. Create a Vercel integration in the Integrations Console with the Redirect URL
   `https://backend.composio.dev/api/v1/auth-apps/add` and the Read (or Read &
   Write) scopes you want agents to use for projects, deployments, domains, DNS,
   environment variables, and Blob storage.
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

## Connecting, re-consent, and using an account

A team administrator chooses **Vercel** under **Cloud** in Add connector,
clicks **Authorize Vercel** and approves the integration on Vercel, choosing the
personal account or team it may access. Composio stores the grant, never Nuphos.
A binding is read-only unless the start request sends `writeConsent: true`.
Each authorization adds its own binding, labeled with the Vercel username and
the connect date, because one Vercel user can install the integration into
several scopes and Nuphos cannot read which one a grant belongs to.

**Existing read-only connections:** bindings created before write support do not
carry `writeEnabled: true` and stay read-only (`403 vercel_write_not_enabled` on
write calls) so existing grants never widen silently. To enable writes, an
administrator reconnects Vercel under the updated consent dialog and removes the
old binding.

The binding starts with an allow-list containing only the authorizing member.
Administrators can change the list in the connector's access editor. An allowed
member must also select the binding in the agent's credential picker; new
sessions leave Vercel unselected.

The built-in `vercel` skill calls the session-scoped execute route
`POST /agent-sessions/:sessionId/teams/:teamId/vercel-integrations/:id/execute`
through `skills/vercel/scripts/composio.sh`. On every call the backend checks the
access list, session selection, and `writeEnabled` flag, resolves the saved
connected account itself (the caller cannot supply an identity), validates the
tool and its arguments against strict Zod schemas, and checks ACTIVE status,
user, toolkit and auth config before running a tool pinned to `20261118_00`.

### Curated tool allow-list (version `20261118_00`)

**Read tools (all bindings):** `VERCEL_GET_AUTH_USER`, `VERCEL_LIST_TEAMS`,
`VERCEL_LIST_PROJECTS`, `VERCEL_GET_PROJECT`, `VERCEL_GET_DEPLOYMENTS`,
`VERCEL_GET_DEPLOYMENT`, `VERCEL_GET_DEPLOYMENT_EVENTS2`,
`VERCEL_GET_RUNTIME_LOGS`, `VERCEL_LIST_DOMAINS`, `VERCEL_GET_PROJECT_DOMAINS`,
`VERCEL_GET_DOMAIN_CONFIG`, `VERCEL_LIST_DNS_RECORDS`,
`VERCEL_GET_STORAGE_STORE`.

**Write tools (`writeEnabled: true` bindings only):** `VERCEL_CREATE_PROJECT2`,
`VERCEL_UPDATE_PROJECT2` (build/framework settings only),
`VERCEL_CREATE_NEW_DEPLOYMENT`, `VERCEL_CANCEL_DEPLOYMENT`,
`VERCEL_REQUEST_PROMOTE`, `VERCEL_REQUEST_ROLLBACK`,
`VERCEL_ADD_PROJECT_DOMAIN`, `VERCEL_VERIFY_PROJECT_DOMAIN`,
`VERCEL_UPDATE_PROJECT_DOMAIN`, `VERCEL_REMOVE_PROJECT_DOMAIN`,
`VERCEL_CREATE_DNS_RECORD`, `VERCEL_UPDATE_DNS_RECORD`,
`VERCEL_DELETE_DNS_RECORD`, `VERCEL_ADD_ENVIRONMENT_VARIABLE`,
`VERCEL_EDIT_PROJECT_ENV`, `VERCEL_DELETE_PROJECT_ENV`,
`VERCEL_CREATE_BLOB_STORE`, `VERCEL_CONNECT_BLOB_STORE`.

Every other Vercel tool fails closed with `400 vercel_tool_not_allowed`,
including environment-variable read/list/pull APIs, auth and Edge Config token
tools, sandbox command execution, protection bypass generators, webhooks, log
drains, Edge Config data reads, artifact/registry downloads, team/project
membership and transfer tools, domain purchases/transfers, and irreversible
project, domain, deployment, Blob store, user, or integration deletions.
Unknown or invalid arguments are rejected with `400 vercel_arguments_not_allowed`.

### Vercel Blob storage

Composio's Vercel toolkit includes Blob store lifecycle tools
(`VERCEL_CREATE_BLOB_STORE`, `VERCEL_CONNECT_BLOB_STORE`,
`VERCEL_GET_STORAGE_STORE`), which can create stores and wire
`BLOB_READ_WRITE_TOKEN` into a project's environments. Data-plane Blob object
uploads (`blob.vercel-storage.com`) use that store-scoped token rather than the
Vercel OAuth API and are not part of the Composio toolkit; keep a store-scoped
token in Nuphos Vault if direct script/CLI uploads are needed.

## Disconnect and failures

Disconnect removes the Nuphos binding, then deletes its Composio connection on a
best-effort basis. It does not uninstall the integration in Vercel; remove it
there if that is also required.

Missing configuration, declined or expired authorization, inactive accounts,
access-list denial and missing session selection fail closed. When Composio
reports an unsuccessful tool result, the route raises `502 vercel_tool_failed`
with a generic message and the Composio log id when available, and the backend
answers it as `503` like every upstream 502. A tool result carrying HTTP 401, or
Vercel's `invalidToken` 403 (an expired one-hour token), instead returns
`403 vercel_reconnect_required`. A tool error that reads as a 403 or "don't have permission"
(and is not `invalidToken`) returns `403 vercel_permission_denied`.

Tool results can contain secrets — in particular, deployment build commands run
with project environment variables and build or runtime logs can print them.
Treat deployment changes and agent transcripts that read logs as sensitive.

## References

- [Composio Vercel toolkit](https://docs.composio.dev/toolkits/vercel)
- [Connected-account management](https://docs.composio.dev/docs/auth-configuration/connected-accounts)
- [Vercel REST API](https://vercel.com/docs/rest-api)
