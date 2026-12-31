# Vercel

Vercel connections install the deployment's own Vercel integration. Nuphos stores
the installation id, the Vercel user id and handle, the authorizing member, and
whether the binding was authorized with write access (`writeEnabled`). Vercel's
access tokens last one hour and have no refresh token, so the backend renews them
itself with the integration's client credentials and the installation id. It
never stores a token and never hands one to an agent.

## Server configuration

Create a Vercel integration in the Integrations Console with the Redirect URL
`<origin>/vercel-app/setup` and the Read (or Read & Write) scopes you want agents
to use for projects, deployments, domains, DNS, environment variables, and Blob
storage. Keep its **Access Tokens** setting on. Then set:

- `VERCEL_CLIENT_ID` and `VERCEL_CLIENT_SECRET`: the integration's client.
- `VERCEL_INTEGRATION_SLUG`: its URL slug (`vercel.com/integrations/<slug>`).

Without all three, connecting returns `503 vercel_not_configured`.

`<origin>` is a public HTTPS origin, resolved like the other OAuth connectors:
`NUPHOS_PUBLIC_BACKEND_URL`, or `NUPHOS_BACKEND_URL` when that is public. After the
install, Vercel returns to `<origin>/vercel-app/setup`, which exchanges the one-time
code, reads the Vercel account, and then opens the `nuphos://vercel-callback`
application link. Completion requires the initiating administrator's authenticated
session and a one-time code, the same deferred completion Trello uses. A pending
authorization expires after 10 minutes.

## Connecting, re-consent, and using an account

A team administrator chooses **Vercel** under **Cloud** in Add connector,
clicks **Authorize Vercel** and installs the integration on Vercel, choosing the
personal account or team it may access.
A binding is read-only unless the start request sends `writeConsent: true`.
Each authorization adds its own binding, labeled with the Vercel username and
the connect date, because one Vercel user can install the integration into
several scopes and Nuphos cannot read which one a grant belongs to.

**Connections made before direct renewal:** a Vercel binding created while Vercel
went through Composio has no installation id and answers
`403 vercel_reconnect_required`. An administrator connects Vercel again and removes
the old binding.

**Existing read-only connections:** only the Desktop app's connect flow grants
writes. A binding connected anywhere else, or created before write support, does
not carry `writeEnabled: true` and stays read-only
(`403 vercel_write_not_enabled` on write calls), so existing grants never widen
silently. To enable writes, an administrator reconnects Vercel from the Desktop
app under the updated consent dialog and removes the old binding.

The binding starts as the authorizing member's personal connector, unless the
connect request shares it with the team. Only that member can switch it between
personal and shared. A member who can use it must also select the binding in the
agent's credential picker; new sessions leave Vercel unselected.

The built-in `vercel` skill calls the session-scoped execute route
`POST /agent-sessions/:sessionId/teams/:teamId/vercel-integrations/:id/execute`
through `skills/vercel/scripts/composio.sh`. On every call the backend checks the
access list, session selection, and `writeEnabled` flag, takes the saved
installation itself (the caller cannot supply an identity), validates the tool and
its arguments against strict Zod schemas, and calls the matching Vercel REST
endpoint with a freshly renewed token. A team installation's `teamId` is added to
calls that do not name a team.

### Curated tool allow-list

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

The tools keep their Composio-era names so existing skills and prompts still work. Every other Vercel tool fails closed with `400 vercel_tool_not_allowed`,
including environment-variable read/list/pull APIs, auth and Edge Config token
tools, sandbox command execution, protection bypass generators, webhooks, log
drains, Edge Config data reads, artifact/registry downloads, team/project
membership and transfer tools, domain purchases/transfers, and irreversible
project, domain, deployment, Blob store, user, or integration deletions.
Unknown or invalid arguments are rejected with `400 vercel_arguments_not_allowed`.

### Vercel Blob storage

The Blob store lifecycle tools (`VERCEL_CREATE_BLOB_STORE`,
`VERCEL_CONNECT_BLOB_STORE`, `VERCEL_GET_STORAGE_STORE`) can create stores and wire
`BLOB_READ_WRITE_TOKEN` into a project's environments. Data-plane Blob object
uploads (`blob.vercel-storage.com`) use that store-scoped token rather than the
Vercel API; keep a store-scoped token in Nuphos Vault if direct script/CLI uploads
are needed.

## Disconnect and failures

Disconnect removes the Nuphos binding. It does not uninstall the integration in
Vercel; remove it there if that is also required.

Missing configuration, declined or expired authorization, access-list denial and
missing session selection fail closed. When Vercel rejects the token (401, or an
`invalidToken` 403 for an expired one), the backend drops the cached token, renews
it and retries once; if Vercel still refuses, or reports the installation removed
or disabled, the call returns `403 vercel_reconnect_required`. Any other 403
returns `403 vercel_permission_denied` with Vercel's error code, and any other
failure `502 vercel_tool_failed`; Vercel's own error text is never forwarded.
`vercel_not_configured` means the integration's client credentials are missing or
rejected on this server.

Tool results can contain secrets — in particular, deployment build commands run
with project environment variables and build or runtime logs can print them.
Treat deployment changes and agent transcripts that read logs as sensitive.

## References

- [Short-lived access tokens](https://vercel.com/docs/integrations/create-integration/short-lived-access-tokens)
- [Vercel REST API](https://vercel.com/docs/rest-api)
