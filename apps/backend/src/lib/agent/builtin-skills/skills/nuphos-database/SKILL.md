---
name: nuphos-database
description: "Inspect Nuphos-managed databases, run read-only MongoDB queries, and draft change requests."
---

# Nuphos-managed databases

This skill is for database resources already connected to Nuphos. For a raw
connection string supplied by the user, use `database-cli` instead.

The canonical API keeps credentials in the backend and enforces both member
access and the connection's Agent policy. Never request or expose the stored
connection URI. Do not call `database_connections`, `database_catalog`, or
`database_query` bound tools.

```bash
SCRIPT=skills/nuphos-database/scripts/database-api.sh
bash "$SCRIPT" "$TEAM" GET
bash "$SCRIPT" "$TEAM" GET "$CONNECTION/catalog"
bash "$SCRIPT" "$TEAM" GET "$CONNECTION/catalog/collections?database=app"
bash "$SCRIPT" "$TEAM" GET "$CONNECTION/catalog/collection?database=app&collection=users"
bash "$SCRIPT" "$TEAM" POST "$CONNECTION/query/mongodb" @/tmp/query.json
bash "$SCRIPT" "$TEAM" GET "$CONNECTION/changes"
bash "$SCRIPT" "$TEAM" GET "$CONNECTION/changes/$CHANGE_ID"
bash "$SCRIPT" "$TEAM" POST "$CONNECTION/changes" @/tmp/change-draft.json
```

Available conversation routes:

| Action | Call |
|---|---|
| List authorized connections | `GET /teams/{teamId}/database-connections` |
| Connection metadata | `GET …/{connectionId}` |
| Databases | `GET …/{connectionId}/catalog?refresh=false` |
| Collections | `GET …/{connectionId}/catalog/collections?database=...&refresh=false` |
| Collection detail | `GET …/{connectionId}/catalog/collection?database=...&collection=...&refresh=false` |
| Bounded MongoDB query | `POST …/{connectionId}/query/mongodb` |
| List change requests | `GET …/{connectionId}/changes` |
| Change request detail | `GET …/{connectionId}/changes/{changeId}` |
| Draft a change request | `POST …/{connectionId}/changes` |

Query body supports the read-only gateway's `find`, `aggregate`, `count`, and
`explain` operations. Fetch the live OpenAPI operation when the exact query or
change-request shape is needed; do not guess fields. Keep filters narrow and
limits small. Server-side JavaScript, direct mutations on the query route,
unbounded results, and connections whose Agent policy does not allow the
requested capability are rejected and audited.

## Drafting database changes for human approval

`POST …/{connectionId}/changes` creates a `draft` MongoDB change request
(`title`, `description`, `risk`, `rollbackPlan`, and validated `statement`).
It requires an `EDITOR` or `ADMINISTRATOR` role (`VIEWER` receives `403`) and
a connection with the `read-only` agent policy.

Creating a draft **never executes** any write against the database. Editing,
submitting, approving, rejecting, canceling, and executing change requests are
deliberately reserved for teammates in the Nuphos app (those routes return
`403` to conversations). After drafting a change request, tell the user the
change ID and ask them to review, submit, approve, and execute it in Nuphos.

The conversation API deliberately does not expose connection creation,
credential tests, access-policy changes, monitoring administration, or
database change submission, approval, or execution. Do not work around a 403
with a raw credential.
