---
name: nuphos-api
description: "Reference for Nuphos-native REST routes, when a task needs a Nuphos API operation."
---

# nuphos-api

Nuphos backend exposes a REST API that wraps most BYOC and BYOS operations the agent needs. When a user asks about teams, accounts, projects, Cloud Run services, clusters, VPCs, firewalls, NACLs, kubeconfigs, credentials, Zeabur projects/servers, or bound integrations, start from this API before guessing cloud CLI commands.

The OpenAPI document is the source of truth for documented routes. Do not rely on a copied route list in this skill; fetch the current schema before choosing an endpoint or request shape. If a needed legacy BYOS route is not in OpenAPI yet, do not probe guessed paths. Use the exact setup script or documented route in the provider skill (`aws`, `gcloud`, `kubectl`, `cloudflare`) instead.

Skills have no agent REST route: list them with the `nuphos-tools` MCP tool `skill_list`, create or revise one with `skill_create` and `skill_upsert`, and delete one with `skill_delete` only when the user explicitly asks (an ADMINISTRATOR for a team skill, as on the Skills page). All four address the team store by default; pass `scope: "personal"` for the conversation owner's personal skills, which works only on the owner's own turn. A refused call returns the reason (for example a VIEWER role writing a team skill, or a guest's turn asking for personal skills).

## Nuphos GUI links

When writing a final answer that mentions a concrete Nuphos resource and the user would benefit from opening it in the desktop UI, search the GUI route catalog instead of guessing the URL:

```bash
rg -i "s3|bucket|ec2|grafana|pod|deployment|github" skills/nuphos-api/references/gui-routes.md
```

Use the matching route template from `skills/nuphos-api/references/gui-routes.md` only when you have every required id listed on that row. If the catalog has no matching route or an id is missing, do not invent a Nuphos URL.

## Fetch the current API schema

Run this first when you need API details:

```bash
bash skills/nuphos-api/scripts/openapi.sh
```

Useful variants:

```bash
# List matching paths / operation ids.
bash skills/nuphos-api/scripts/openapi.sh --path clusters
bash skills/nuphos-api/scripts/openapi.sh --path linode-accounts
bash skills/nuphos-api/scripts/openapi.sh --path github-installations
bash skills/nuphos-api/scripts/openapi.sh --path cloud-run-services
bash skills/nuphos-api/scripts/openapi.sh --path credentials

# Print one operation with parameters, requestBody, and responses.
bash skills/nuphos-api/scripts/openapi.sh --operation agentSessions.get

# Save and print the full OpenAPI JSON.
bash skills/nuphos-api/scripts/openapi.sh --raw

# Reuse the cached schema when the API is temporarily unreachable.
bash skills/nuphos-api/scripts/openapi.sh --no-refresh --path clusters
```

The script fetches `$NUPHOS_BACKEND_URL/openapi.json`, caches it at `/tmp/nuphos-openapi.json`, and prints a compact summary by default so the agent can inspect the live contract without reading a huge JSON blob in every turn. If refresh fails but a cache exists, it falls back to the cached schema.

Always call Nuphos backend APIs through the `ac` helper or `${NUPHOS_BACKEND_URL:?NUPHOS_BACKEND_URL is not set}`. Never hard-code a backend origin such as `https://api.nuphos.ai`: the runtime sets `NUPHOS_BACKEND_URL` to the backend this conversation uses (in local dev, through the developer tunnel), and a call without it must fail rather than go elsewhere.

Do not fetch raw provider credentials from Nuphos credential endpoints just to inspect a third-party provider. For Zeabur, use the documented Nuphos API routes under `/teams/{teamId}/zeabur-providers/...` for providers, projects, and servers. Do not put a Zeabur token into shell commands, logs, or external GraphQL calls.

## Auth

All API routes except health/openapi-style public routes should be called with:

```bash
Authorization: Bearer $NUPHOS_TOKEN
```

The token is already exported in the sandbox. In a classic sandbox it is the
current user's session. When `NUPHOS_SESSION_ID` is set it is a conversation
principal: call the same `/teams/...` URLs, and the backend automatically
limits the request to that conversation's team, selected credentials, and
explicitly supported API capabilities. Do not inspect, print, replace, or test
the token. A `403 conversation_api_forbidden` is an authoritative capability
boundary; use the provider's semantic scripts or explain that the operation is
not available instead of looking for another token or route.

Reusable helper:

```bash
ac() (h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM && printf 'Authorization: Bearer %s\n' "$NUPHOS_TOKEN" >"$h" && curl -sS -H "@$h" "${NUPHOS_BACKEND_URL:?NUPHOS_BACKEND_URL is not set}$1" "${@:2}")
```

Call the backend with `curl` (this helper or a skill's scripts), not an HTTP
client you write yourself. A CDN in front of the backend can reject some
default client signatures before the request reaches Nuphos. Python's
`urllib` is one example: it gets `403` with the plain-text body
`error code: 1010`. Only a JSON `403` comes from Nuphos itself.

## Admin routes and human-only operations

In a conversation principal (`NUPHOS_SESSION_ID` set) the allow-list is the
whole story: admin-only routes, `GET /teams/:teamId` itself, and every route
that creates, edits, or removes a cloud/integration binding are denied over
HTTP no matter what role the signed-in user holds. Checking the role proves
nothing — there is no token that turns them on.

Connectors are the exception, through the `manage_connector` tool rather than
HTTP. For a team Admin it creates, updates or deletes a connector on the same
route as the app. Ask for each secret with a `request_user_decision`
`credential` card with `forConnector: true`, and pass the `nuphos-sealed:`
handle it gives in place of the value. A delete, or a change that spends a
secret, changes a URL or shares the connector, answers
`confirmation_required`: a team Admin approves the card, then call again
with the same arguments and `confirm: <requestId>`. Kinds that a person adds
with a sign-in or an install can only be deleted; ask for those with an
`integration` card.

So on `403 conversation_api_forbidden`, do not report it as missing permissions
and do not ask for the API to be opened. For a connector, use
`manage_connector`. Otherwise say plainly that agents cannot perform this
operation, and name the step the user takes in the Nuphos app, including the
exact values they need to enter. Do everything you *can* do first, so only the
human step is left.

In a classic sandbox (no `NUPHOS_SESSION_ID`) the token is the user's own
session and admin routes follow the user's team role as usual.

If the work requires external credentials or capabilities outside Nuphos API access, such as a cloud CLI action that Nuphos does not expose, use the relevant `aws`, `gcloud`, `kubectl`, `github`, `grafana`, or `cloudflare` skill.

## Workflow

1. For a Nuphos API task, fetch the latest OpenAPI schema with `scripts/openapi.sh`. For provider credential setup or a provider-specific workflow, load that provider skill and use its semantic scripts instead.
2. Pick the matching operation from the live schema.
3. Use `ac` to call the endpoint with `$NUPHOS_TOKEN`.
4. For a destructive or high-risk mutation, ask for approval with `request_user_decision` (category `approval`) before executing it.
5. For read-only questions, call the API directly and summarize the result.

The sandbox has `jq`; use it for JSON formatting and filtering instead of
starting a Python process. Reach for Python only when the transformation is too
complex to express clearly in `jq`.
