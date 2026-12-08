---
name: teable
description: "Read Teable bases, tables and records (read-only) with a token from the Nuphos Vault."
---

# teable

## Session isolation

Keep CLI credentials and settings inside the current session's `HOME` (`NUPHOS_SESSION_HOME`) and respect the supplied CLI config environment variables. Do not copy another session's or the runtime owner's credentials. Without `NUPHOS_SESSION_HOME`, CLI defaults may use shared runtime configuration; be aware of the affected scope.

Changing runtime-global settings is possible, but strongly discouraged unless the user understands the impact on other sessions and explicitly requests it. Explain the shared scope first; do not unset session isolation variables, write to the runtime owner's home, use a shared OS credential store, or modify shared shell startup files as routine setup. This is configuration isolation, not an OS security boundary.

Use this skill when the user wants you to **read** data in their **Teable** workspace,
for example to look up a customer record in a CRM base, list a table's fields, or filter records,
using a Teable personal access token the user keeps in their Nuphos Vault.

> **Read-only.** Only `GET` requests are documented here. Do not create, update or delete
> records, fields or tables, even if the token would allow it. The token is created by
> the user and may be more powerful than this skill uses.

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

# Never put the token on a command line: curl reads the header from a file descriptor.
tb() {
  # usage: tb <path> [curl args...]   (GET only)
  local path="$1"; shift
  curl -sS --fail-with-body -G "${TEABLE_BASE_URL}${path}" \
    -H @<(printf 'Authorization: Bearer %s\n' "$(cat "$TOKEN_FILE")") \
    -H 'Accept: application/json' "$@"
}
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

Errors: `401` means the token is invalid or expired; `403` means the token's permission preset
(Read only / Edit data / Build / Full access) or its space selection does not cover the call.
Tell the user which call failed and what they can change; do not retry in a loop.

If a base does not appear, the token's owner has no access to it.

Docs: https://help.teable.ai/en/api-doc/token and https://help.teable.ai/en/api-reference
