---
name: monid
description: "Find and run Monid data endpoints using your own Vault API key or the team's included budget."
---

# Monid

Monid is a catalog of paid data endpoints from many providers: web search,
scraping, social media, company and people enrichment, maps and more.

## Which credential to use (precedence)

Check the conversation's enabled credentials (`list_credentials` or the credentials
section):

1. **Own Monid API key (Nuphos Vault)** — if this conversation has a selected
   Monid Vault connection (`vaultOwner`, `vaultItem`), **always use it instead of
   the included budget**:
   - Call `vault_get { device, owner, item }` on a selected enrolled computer to
     decrypt the key into a local file (`KEY_FILE`). Never print the key.
   - Run `monid-api.sh` with `MONID_KEY_FILE="$KEY_FILE"` so requests go directly
     to `https://api.monid.ai/v1/...` (not `/usage`, which is only for the
     managed budget). Because `monid-api.sh` lives in the agent runtime's skills
     directory, use it when the agent is running on that enrolled computer; if
     `vault_get` wrote `KEY_FILE` on a different `local_exec` computer, call
     `https://api.monid.ai/v1/...` directly on that computer with `curl` using a
     `0600` temp header file (`curl -H @file`, never putting the key in argv).
   - Your own key is not restricted to the managed monthly cap or read-only
     filter; still ask for confirmation before running any endpoint that creates,
     modifies, or sends external data.
2. **Managed Monid (included budget)** — otherwise, if managed Monid (`id=monid`)
   is enabled, omit `MONID_KEY_FILE` so `monid-api.sh` routes through the server's
   managed proxy on the team's monthly included budget (read-only endpoints only;
   resets at the start of the next UTC month). "Read-only" means nothing is
   created or changed outside the response, so generation endpoints with no side
   effects (for example, an image or audio returned by the run) are included.
   They are billed like any other run.

## Running endpoints

Use the team ID supplied by the current conversation:

```bash
SCRIPT=skills/monid/scripts/monid-api.sh

# Mode 1: Own Monid API key from Nuphos Vault (run on the enrolled computer)
# KEY_FILE=<path returned by vault_get>
MONID_KEY_FILE="$KEY_FILE" bash "$SCRIPT" "$TEAM_ID" POST /v1/discover/endpoints '{"q":"web search with page text","readonly":true}'
MONID_KEY_FILE="$KEY_FILE" bash "$SCRIPT" "$TEAM_ID" POST /v1/inspect '{"provider":"exa","endpoint":"/search"}'
MONID_KEY_FILE="$KEY_FILE" bash "$SCRIPT" "$TEAM_ID" POST /v1/run @run.json

# Mode 2: Managed Monid (team's included monthly budget)
bash "$SCRIPT" "$TEAM_ID" GET /usage
bash "$SCRIPT" "$TEAM_ID" POST /v1/discover/endpoints '{"q":"web search with page text","readonly":true}'
bash "$SCRIPT" "$TEAM_ID" POST /v1/inspect '{"provider":"exa","endpoint":"/search"}'
bash "$SCRIPT" "$TEAM_ID" POST /v1/run @run.json
bash "$SCRIPT" "$TEAM_ID" GET "/v1/runs/$RUN_ID"
bash "$SCRIPT" "$TEAM_ID" POST "/v1/runs/$RUN_ID/stop"
```

1. Discover endpoints (pass `"readonly": true` when using the included budget).
2. Inspect the endpoint you picked and build `input` from its schema. When using
   the included budget, check its price against what `GET /usage` says is left.
3. Run with `{"provider":…,"endpoint":…,"input":{…},"maxCost":0.2}`. Set
   `maxCost` in USD near the inspected price; under the included budget the server
   caps it at what the budget and its per-run limit allow.
4. A `202` means the run is still going: poll `GET /v1/runs/$RUN_ID` until its
   status is final, and stop it if you no longer need it. A run that ends
   `STOPPED` costs nothing, but a stop Monid cannot confirm in time ends the
   run `COMPLETED`, billed for the time it ran.

Other routes also exist: `POST /v1/discover` and its `/categories` and
`/providers` groupings, `GET /v1/endpoints`, and `GET /v1/runs`.

## Errors

- `403 monid_endpoint_not_allowed`: the endpoint is not read-only. Pick a
  read-only one, or select an own Vault-backed Monid API key connection for this
  conversation.
- `402 monid_budget_exhausted`: the monthly included budget is used up until
  `resetsAt`. `402 monid_not_included`: this team has no included Monid budget.
  Tell the user (they can connect their own Monid API key via Nuphos Vault); do
  not retry.
- `503 monid_not_configured`: managed Monid is not available on this server.
- `503 monid_unavailable`: managed Monid is temporarily unavailable on the
  server's side (the team's budget is not the cause), including
  runs blocked (`BLOCKED`) by a control on the server's Monid workspace. Do not
  retry. Tell the user, and that they can select their own Monid API key from
  Nuphos Vault for this conversation. The user cannot change that workspace: do
  not send them to a Monid admin or workspace owner, and do not call
  `/controls`.
- `401` with `MONID_KEY_FILE`: the Monid API key in Nuphos Vault is invalid or
  revoked. Tell the user to update the Vault item; do not retry.

Every run is billed, including failed ones with a provider cost. Run what the
task needs and reuse results instead of running the same query again.
