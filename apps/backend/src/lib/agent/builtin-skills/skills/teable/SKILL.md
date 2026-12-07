---
name: teable
description: "Read bases, tables, fields and records from a team-bound Teable account (read-only)."
---

# teable

## Session isolation

Keep CLI credentials and settings inside the current session's `HOME` (`NUPHOS_SESSION_HOME`) and respect the supplied CLI config environment variables. Do not copy another session's or the runtime owner's credentials. Without `NUPHOS_SESSION_HOME`, CLI defaults may use shared runtime configuration; be aware of the affected scope.

Changing runtime-global settings is possible, but strongly discouraged unless the user understands the impact on other sessions and explicitly requests it. Explain the shared scope first; do not unset session isolation variables, write to the runtime owner's home, use a shared OS credential store, or modify shared shell startup files as routine setup. This is configuration isolation, not an OS security boundary.

Use this skill when the user wants you to **read** data in their **Teable** workspace,
for example to look up a customer record in a CRM base, list a table's fields, or filter records,
using the **Teable account** their team has already bound to Nuphos.

> **Read-only.** Only `GET` requests are documented here. Do not create, update or delete
> records, fields or tables, even if the bound token would allow it. The token is created by
> the member and may be more powerful than this skill uses.

## Setup

The bound Teable accounts are listed under **Teable accounts:** in the credential section of the
system prompt. Each line carries the `accountId`, `label`, an optional `baseUrl` and a ready-to-run
`setupCommand`. Pick one (most teams have exactly one) and run its `setupCommand` verbatim:

```bash
bash skills/teable/scripts/setup-credentials.sh <teamId> <accountId>
source ~/.teable/nuphos.env   # exports TEABLE_BASE_URL and TEABLE_TOKEN

# Never put the token on a command line: curl reads the header from a file
# descriptor, so it does not show up in process arguments.
tb() {
  # usage: tb <path> [curl args...]   (GET only)
  local path="$1"; shift
  curl -sS --fail-with-body -G "${TEABLE_BASE_URL}${path}" \
    -H @<(printf 'Authorization: Bearer %s\n' "$TEABLE_TOKEN") \
    -H 'Accept: application/json' "$@"
}
```

`TEABLE_BASE_URL` is `https://app.teable.ai/api` for Teable Cloud, or the self-hosted instance's
`/api` URL. Never print `$TEABLE_TOKEN` or the contents of `~/.teable/nuphos.env`.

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

Errors: `401` means the token is invalid or expired; `403` means the token's permission preset
(Read only / Edit data / Build / Full access) or its space selection does not cover the call.
Tell the user which call failed and what they can change; do not retry in a loop.

Teable access is per member and per binding: if a base does not appear, the token's owner has no
access to it.

Docs: https://help.teable.ai/en/api-doc/token and https://help.teable.ai/en/api-reference
