---
name: monid
description: "Find and run Monid data endpoints (search, scraping, enrichment) on the team's included budget."
---

# Monid

Monid is a catalog of paid data endpoints from many providers: web search,
scraping, social media, company and people enrichment, maps and more. This
server runs them with its own Monid account, so the team needs no Monid key.
Each team has a monthly included budget; runs stop when it is used up and the
budget resets at the start of the next UTC month.

Use the team ID supplied by the current conversation:

```bash
SCRIPT=skills/monid/scripts/monid-api.sh
bash "$SCRIPT" "$TEAM_ID" GET /usage
bash "$SCRIPT" "$TEAM_ID" POST /v1/discover/endpoints '{"q":"web search with page text","readonly":true}'
bash "$SCRIPT" "$TEAM_ID" POST /v1/inspect '{"provider":"exa","endpoint":"/search"}'
bash "$SCRIPT" "$TEAM_ID" POST /v1/run @run.json
bash "$SCRIPT" "$TEAM_ID" GET "/v1/runs/$RUN_ID"
bash "$SCRIPT" "$TEAM_ID" POST "/v1/runs/$RUN_ID/stop"
```

1. Discover with `"readonly": true`: only read-only endpoints (ones that
   create, change or send nothing outside their response) can run here.
2. Inspect the endpoint you picked and build `input` from its schema. Check
   its price against what `/usage` says is left.
3. Run with `{"provider":…,"endpoint":…,"input":{…},"maxCost":0.2}`. Set
   `maxCost` in USD near the inspected price; the server caps it at what the
   budget and its per-run limit allow.
4. A `202` means the run is still going: poll `GET /v1/runs/$RUN_ID` until its
   status is final, and stop it if you no longer need it. A run that ends
   `STOPPED` costs nothing, but a stop Monid cannot confirm in time ends the
   run `COMPLETED`, billed for the time it ran.

Other routes also exist: `POST /v1/discover` and its `/categories` and
`/providers` groupings, `GET /v1/endpoints`, and `GET /v1/runs`. Nothing else in
Monid is reachable here.

## Errors

- `403 monid_endpoint_not_allowed`: the endpoint is not read-only. Pick a
  read-only one, or have the team use its own Monid account for it.
- `402 monid_budget_exhausted`: the monthly budget is used up until `resetsAt`.
  `402 monid_not_included`: this team has no Monid budget. Tell the user; do
  not retry.
- `503 monid_not_configured` or `monid_unavailable`: Monid is not available on
  this server right now. Do not retry in a loop.

Every run is billed, including failed ones with a provider cost. Run what the
task needs and reuse results instead of running the same query again.
