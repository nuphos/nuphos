---
name: teable
description: "Read and update Teable bases, tables and records with a token from the Nuphos Vault."
---

# teable

## Session isolation

Keep CLI credentials and settings inside the current session's `HOME` (`NUPHOS_SESSION_HOME`) and respect the supplied CLI config environment variables. Do not copy another session's or the runtime owner's credentials. Without `NUPHOS_SESSION_HOME`, CLI defaults may use shared runtime configuration; be aware of the affected scope.

Changing runtime-global settings is possible, but strongly discouraged unless the user understands the impact on other sessions and explicitly requests it. Explain the shared scope first; do not unset session isolation variables, write to the runtime owner's home, use a shared OS credential store, or modify shared shell startup files as routine setup. This is configuration isolation, not an OS security boundary.

Use this skill when the user wants you to read or update data in their **Teable** workspace
(for example looking up or editing records in a base, listing fields, or managing tables and
fields) using a Teable personal access token the user keeps in their Nuphos Vault.

> **Confirm before destructive or broad writes.** Access is governed by the Vault token's
> Teable permission preset (`Read only` / `Edit data` / `Build` / `Full access`) and space
> selection. An explicit, specific user instruction for a single record (such as "set row X
> status to Done") counts as confirmation for that edit once the target base, table, and record
> are clear. Before any **bulk edit (multiple records)**, any **delete**, or any **schema
> change** (fields, tables, or views), summarize the target base/table, exact changes, and
> affected record IDs/names and count, and wait for explicit confirmation first.

## Setup

The Teable token is a **Nuphos Vault** item, not a connector: Nuphos never stores it. The user
adds it once under Settings → Vault (an item whose value is the personal access token, for example
named `teable`) and shares it with a registered computer. A cloud sandbox with no registered computer cannot read Vault; that is a deliberate access boundary, so do not look for a workaround. Then:

```bash
# 1. vault_list {device} lists the items shared with that computer (never values). `device` is the
#    same selected computer ID local_exec takes.
# 2. vault_get {device, owner, item} writes the value to a file only that computer's OS user can
#    read and returns its path ON THAT COMPUTER. It never returns the value.
# 3. Run everything below on that computer through local_exec with the same `device` (or in your
#    own shell only when you are running on it).
TOKEN_FILE=<path from vault_get>
TEABLE_BASE_URL=${TEABLE_BASE_URL:-https://app.teable.ai/api}   # a self-hosted instance's /api URL

# Never put the token on a command line: curl reads the header from a private file.
tb() (
  # usage: tb <path> [curl args...]   (GET)
  local path="$1"; shift
  h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM
  printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_FILE")" >"$h"
  curl -sS --fail-with-body -G "${TEABLE_BASE_URL}${path}" \
    -H "@$h" \
    -H 'Accept: application/json' "$@"
)

tb_write() (
  # usage: tb_write <POST|PATCH|DELETE> <path> [curl args...]
  local method="$1" path="$2"; shift 2
  h=$(mktemp) && trap 'rm -f "$h"' EXIT HUP INT TERM
  printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_FILE")" >"$h"
  curl -sS --fail-with-body -X "$method" "${TEABLE_BASE_URL}${path}" \
    -H "@$h" \
    -H 'Accept: application/json' "$@"
)
```

If `vault_list` shows no Teable item, or `vault_get` says the computer is not enrolled or the item
is not shared with it, tell the user exactly that and stop: do not ask them to paste the token.
Never print the token or the file's contents.

## Reading data

```bash
tb /base/access/all                      # bases the token can see: id, name, spaceId
tb /base/<baseId>/table                  # tables in a base
tb /table/<tableId>/field                # fields (columns) of a table
tb /table/<tableId>/record \
  --data-urlencode 'take=20' --data-urlencode 'fieldKeyType=name'   # first 20 records
tb /table/<tableId>/record/<recordId>    # one record
```

Record list parameters: `take` (default 100, max 1000), `skip`, `projection[]` (field names or
ids, depending on `fieldKeyType`), `filter` (JSON), `search`, `orderBy`, `viewId`, `fieldKeyType`
(`name` default, `id`, `dbFieldName`), `cellFormat` (`json` or `text`). A record is
`{ id, fields: { <field>: <value> } }`. Page with `skip` in steps of `take` until fewer than
`take` records return. Ask for only the fields you need with `projection[]`.

## Writing data

What succeeds is enforced by the Vault token's permission preset in Teable. Confirm before bulk
edits, deletes, or schema changes as noted above.

```bash
# Create records
tb_write POST /table/<tableId>/record -H 'Content-Type: application/json' --data-binary @- <<'JSON'
{
  "fieldKeyType": "name",
  "records": [
    { "fields": { "Name": "Acme Corp", "Status": "Active" } }
  ]
}
JSON

# Update a single record (pass null for a field to clear it; omitted fields stay unchanged)
tb_write PATCH /table/<tableId>/record/<recordId> -H 'Content-Type: application/json' --data-binary @- <<'JSON'
{
  "fieldKeyType": "name",
  "record": { "fields": { "Status": "Archived" } }
}
JSON

# Update multiple records
tb_write PATCH /table/<tableId>/record -H 'Content-Type: application/json' --data-binary @- <<'JSON'
{
  "fieldKeyType": "name",
  "records": [
    { "id": "<recordId>", "fields": { "Status": "Archived" } }
  ]
}
JSON

# Permanently delete one record (list the target record ID/name and confirm first; report it afterward)
tb_write DELETE /table/<tableId>/record/<recordId>

# Permanently delete multiple records (list every target record ID/name and confirm first; report them afterward)
tb_write DELETE /table/<tableId>/record -G --data-urlencode 'recordIds[]=<recordId>'
```

Record deletions are permanent in the Teable API. Always list the record IDs and primary field
names you are about to delete, wait for explicit confirmation, and report the deleted record IDs
afterward.

When the token preset allows schema changes (`Build` or `Full access`), `tb_write` also works for
table and field endpoints such as `POST /base/<baseId>/table` and `/table/<tableId>/field`. Always
confirm schema modifications with the user beforehand.

## Errors

- `401`: the token is invalid or expired.
- `403`: the token's permission preset (`Read only` / `Edit data` / `Build` / `Full access`) or
  its space selection does not cover the call. Tell the user which call failed and what permission
  preset is needed; do not retry in a loop.
- If a base does not appear, the token's owner has no access to it.

Docs: https://help.teable.ai/en/api-doc/token and https://help.teable.ai/en/api-reference
