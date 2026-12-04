# Vercel

Vercel connections use Vercel OAuth, with the grant held by Composio. Nuphos stores the
connected-account identifier, the Vercel user id and handle, and the authorizing
member. It never stores or hands out the token, and the Composio API key stays
on the backend. The connection is read-only: agents read projects, deployments,
build and runtime logs, and domains.

## Server configuration

Set `NUPHOS_COMPOSIO_API_KEY` to a Composio project's API key. That turns on
every Composio connector, Vercel included; there is no separate Vercel switch.
Composio has no managed Vercel OAuth app, so the deployment brings its own:

1. Create a Vercel integration in the Integrations Console with the Redirect URL
   `https://backend.composio.dev/api/v1/auth-apps/add` and Read access for the
   user, team, project, deployment and domain scopes.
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
personal account or team it may read. Composio stores the grant, never Nuphos.
Each authorization adds its own binding, labeled with the Vercel username and
the connect date, because one Vercel user can install the integration into
several scopes and Nuphos cannot read which one a grant belongs to. After
connecting again to replace a revoked grant, remove the old binding; it keeps
failing, with `403 vercel_reconnect_required` when Vercel rejects its token, or
with `503 vercel_tool_failed` once the integration was uninstalled on Vercel.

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

Only these tools are forwarded, with strict argument schemas:

| Tool                            | Purpose                            |
| ------------------------------- | ---------------------------------- |
| `VERCEL_GET_AUTH_USER`          | The connected Vercel account       |
| `VERCEL_LIST_TEAMS`             | Teams                              |
| `VERCEL_LIST_PROJECTS`          | Projects                           |
| `VERCEL_GET_PROJECT`            | One project                        |
| `VERCEL_GET_DEPLOYMENTS`        | Deployments                        |
| `VERCEL_GET_DEPLOYMENT`         | One deployment                     |
| `VERCEL_GET_DEPLOYMENT_EVENTS2` | Build output and deployment events |
| `VERCEL_GET_RUNTIME_LOGS`       | Runtime logs                       |
| `VERCEL_LIST_DOMAINS`           | Domains                            |
| `VERCEL_GET_PROJECT_DOMAINS`    | A project's domains                |

Every other Vercel tool is refused with `vercel_tool_not_allowed`, including
deploys, promotions, domain and DNS changes, and environment variable reads,
whose values are secrets. Unknown arguments are rejected with
`vercel_arguments_not_allowed`.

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
