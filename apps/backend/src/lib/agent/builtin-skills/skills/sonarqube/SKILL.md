---
name: sonarqube
description: "Inspect and triage SonarQube projects: Quality Gates, issues, hotspots, comments, status."
---

# SonarQube

Use this skill to inspect and triage analysis results in a SonarQube instance
that the user's Nuphos team has connected. Nuphos keeps the SonarQube token
encrypted on the backend. The Agent calls Nuphos endpoints and never receives
the token.

This connector does **not** grant access to GitHub, GitLab, or the user's source
repository. Do not request or clone a repository unless the user separately asks
for that action and an authorized source-control connector is available.

## Pick the instance and find projects

The bound SonarQube integrations are already listed for you under **SonarQube integrations**
in the credential section of the system prompt. Each line carries the `integrationId`,
`label`, `baseUrl`, and `proxyBase` with the team id already filled in. Pick the exact
integration the user names; when several exist and the user did not identify one, ask
instead of guessing.

```bash
ac() (h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM && printf 'Authorization: Bearer %s\n' "$NUPHOS_TOKEN" >"$h" && curl -sS -H "@$h" "${NUPHOS_BACKEND_URL:?NUPHOS_BACKEND_URL is not set}$1" "${@:2}")

SQ=<integrationId from the credential section>

# Search visible projects. q is optional; results are paginated.
SEARCH='<search text>'
ac "/teams/$TEAM/sonarqube-integrations/$SQ/projects" --get \
  --data-urlencode "q=$SEARCH" \
  --data-urlencode 'page=1' \
  --data-urlencode 'pageSize=100' | jq .
```

If the credential section lists no SonarQube integrations, tell the user a team admin needs to
connect one first — you cannot connect it for them.

### Fallback: discover integrations yourself

Only if the credential section is missing or looks stale. `$TEAM` is exported in the runtime
environment.

```bash
ac /teams/$TEAM/sonarqube-integrations | jq .
```

An empty project list usually means the token is valid but its user lacks
`Browse` permission on projects. Say that precisely; do not suggest making the
token a global administrator as a first fix.

## Read one project's quality posture

Project keys, branch names, and pull-request IDs must be URL encoded. `branch`
and `pullRequest` are mutually exclusive.

```bash
PROJECT=<exact project key>

# Preferred summary: Quality Gate + measures + unresolved issues + Hotspots + recent analyses.
ac "/teams/$TEAM/sonarqube-integrations/$SQ/report" --get \
  --data-urlencode "projectKey=$PROJECT" | jq .

# A non-default branch:
BRANCH='<exact branch>'
ac "/teams/$TEAM/sonarqube-integrations/$SQ/report" --get \
  --data-urlencode "projectKey=$PROJECT" \
  --data-urlencode "branch=$BRANCH" | jq .

# A pull request:
PULL_REQUEST='<number>'
ac "/teams/$TEAM/sonarqube-integrations/$SQ/report" --get \
  --data-urlencode "projectKey=$PROJECT" \
  --data-urlencode "pullRequest=$PULL_REQUEST" | jq .
```

## Focused reads

```bash
# Unresolved issues. Optional comma-separated filters: types and severities.
ac "/teams/$TEAM/sonarqube-integrations/$SQ/issues" --get \
  --data-urlencode "projectKey=$PROJECT" \
  --data-urlencode 'resolved=false' \
  --data-urlencode 'page=1' \
  --data-urlencode 'pageSize=100' | jq .

# Hotspots waiting for review.
ac "/teams/$TEAM/sonarqube-integrations/$SQ/hotspots" --get \
  --data-urlencode "projectKey=$PROJECT" \
  --data-urlencode 'page=1' \
  --data-urlencode 'pageSize=100' | jq .

# Quality Gate, measures, analyses, and Compute Engine task status.
ac "/teams/$TEAM/sonarqube-integrations/$SQ/quality-gate" --get --data-urlencode "projectKey=$PROJECT" | jq .
ac "/teams/$TEAM/sonarqube-integrations/$SQ/measures" --get --data-urlencode "projectKey=$PROJECT" | jq .
ac "/teams/$TEAM/sonarqube-integrations/$SQ/analyses" --get --data-urlencode "projectKey=$PROJECT" --data-urlencode 'pageSize=20' | jq .
ac "/teams/$TEAM/sonarqube-integrations/$SQ/tasks/<task id>" | jq .
```

## Controlled proxy for reads and triage writes

Every allowed SonarQube Web API path under `/api/*` maps onto `proxyBase`:

```
${NUPHOS_BACKEND_URL}/teams/$TEAM/sonarqube-integrations/$SQ/proxy/api/<endpoint>
```

- **Role boundary**: `VIEWER` members may only use their own private binding
  (team-shared bindings are denied to Viewers) and are limited to `GET` reads.
  `POST` triage writes require `EDITOR` or `ADMINISTRATOR` role and matching
  project permissions on the stored SonarQube token.
- **Strict allow-list**: Only exact allow-listed endpoints are forwarded; every
  other endpoint returns `403` before leaving Nuphos.
  - Allowed `GET` reads: `api/components/{search,show,tree}`,
    `api/issues/{search,changelog,tags,authors}`, `api/hotspots/{search,show}`,
    `api/rules/{search,show}`, `api/sources/{lines,show,raw}`,
    `api/measures/{component,component_tree}`,
    `api/qualitygates/{project_status,show,list}`,
    `api/project_analyses/search`, `api/project_branches/list`,
    `api/project_pull_requests/list`, `api/ce/{task,activity,component}`.
  - Allowed `POST` triage writes:
    `api/issues/{do_transition,assign,add_comment,edit_comment,delete_comment,set_tags,set_severity,set_type,bulk_change}`
    and `api/hotspots/{change_status,assign,add_comment,edit_comment,delete_comment}`.
- **Confirm before writing**: Before transitioning, assigning, commenting,
  tagging, or reviewing issues or hotspots, summarize the exact issue/hotspot
  keys and action and get explicit user confirmation first.

```bash
PROXY="/teams/$TEAM/sonarqube-integrations/$SQ/proxy"

# Transition an issue (e.g. falsepositive, wontfix, accept, confirm, reopen)
ac "$PROXY/api/issues/do_transition" -X POST \
  --data-urlencode "issue=<issueKey>" \
  --data-urlencode "transition=falsepositive" | jq .

# Assign an issue (omit assignee to unassign)
ac "$PROXY/api/issues/assign" -X POST \
  --data-urlencode "issue=<issueKey>" \
  --data-urlencode "assignee=<login>" | jq .

# Add a comment to an issue
ac "$PROXY/api/issues/add_comment" -X POST \
  --data-urlencode "issue=<issueKey>" \
  --data-urlencode "text=Reviewed and tracked in follow-up task." | jq .

# Review a Hotspot (status: REVIEWED or TO_REVIEW; resolution: FIXED, SAFE, or ACKNOWLEDGED)
ac "$PROXY/api/hotspots/change_status" -X POST \
  --data-urlencode "hotspot=<hotspotKey>" \
  --data-urlencode "status=REVIEWED" \
  --data-urlencode "resolution=SAFE" \
  --data-urlencode "comment=Validated input is bounded." | jq .
```

## Interpreting findings

- Lead with the Quality Gate result and the exact failed conditions.
- Group repetitive issues by rule and component. Give totals, representative
  locations, likely impact, and a concrete remediation rather than pasting a
  long raw issue list.
- Distinguish `new code` conditions from overall-code debt.
- When the user asks whether a fix worked, compare the latest analysis timestamp,
  gate conditions, and issue counts with the previous analysis. Do not claim the
  source was re-scanned unless a new analysis actually appears.

## Starting a new scan

The SonarQube Web API stores and exposes results; it does not scan source code.
A new scan requires an authorized scanner runner that already has access to a
specific source checkout. When `sonarqube_scan_fixture` is present in the
current tool list, follow its isolated development fixture workflow; otherwise
do not try to reproduce a scan with `bash`.

## Guardrails

- Always route calls through the Nuphos backend endpoints or `proxyBase`. Do not
  call the upstream SonarQube API directly or ask the user to paste a token into chat.
- Never expose the bound token, even in debugging output.
- Confirm with the user before any write or triage transition, especially bulk edits.
