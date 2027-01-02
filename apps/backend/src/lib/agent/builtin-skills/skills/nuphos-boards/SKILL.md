---
name: nuphos-boards
description: Create and work on team Boards in Nuphos. Read or edit their items and revise their HTML.
---

# Nuphos Boards

Use the team ID supplied by the current conversation and the bundled script. It uses the existing conversation token. On a board the whole team sees, viewers can read and editors and administrators can write. A private board or one shared with named members follows its own access instead; see Visibility.

```bash
SCRIPT=skills/nuphos-boards/scripts/boards-api.sh
bash "$SCRIPT" "$TEAM_ID" GET
bash "$SCRIPT" "$TEAM_ID" POST '' @board.json
bash "$SCRIPT" "$TEAM_ID" GET "/$BOARD_ID"
bash "$SCRIPT" "$TEAM_ID" PATCH "/$BOARD_ID" @board-patch.json
bash "$SCRIPT" "$TEAM_ID" GET "/$BOARD_ID/items"
bash "$SCRIPT" "$TEAM_ID" POST "/$BOARD_ID/items" @item.json
bash "$SCRIPT" "$TEAM_ID" GET "/$BOARD_ID/items/$ITEM_ID"
bash "$SCRIPT" "$TEAM_ID" PATCH "/$BOARD_ID/items/$ITEM_ID" @item-update.json
bash "$SCRIPT" "$TEAM_ID" DELETE "/$BOARD_ID/items/$ITEM_ID" @item-version.json
bash "$SCRIPT" "$TEAM_ID" DELETE "/$BOARD_ID"
```

- Create a board with `{"title":"Project tasks","html":"<!doctype html>..."}`. Use metadata PATCH to change only supplied fields. The optional `botId` is the conversation ID of a Bot you own in this team; `null` clears it.
- A Board saved from a chat artifact has `source` (`sessionId`, `artifactId`). When `render_artifact` returns `savedBoard`, the user saved that artifact as Board `savedBoard.id`: change its HTML with metadata PATCH and keep data in its items. A new artifact version does not update the Board.
- Create items with `{"data":{"status":"open"}}`. The server supplies the item ID and starts its version at 1.
- Update replaces the item's JSON data, using `{"version":1,"data":{"status":"done"}}`. Delete an item using `{"version":1}`. On HTTP 409 with code `board_item_conflict`, fetch the latest item, reconcile other edits with your intended change, then retry with its latest version. If it was deleted, preserve your draft and check before recreating it.
- Keep credentials and private session data out of Board HTML and items. Everyone who can open the board can read them, and that is the whole team unless the board is private or shared with named members. Write self-contained HTML that can run without network access.
- A row of in-page anchor links (`<a href="#sec-…">` chips) must stay visible while the page scrolls. Make it a direct child of the scrolling page, not inside a header that scrolls away, with `position:sticky;top:0`, an opaque background from the page's background variable, a `z-index` above the content, and `flex-wrap:nowrap;overflow-x:auto` (links `flex:none`) so it scrolls sideways on narrow screens instead of wrapping. Give each target a `scroll-margin-top` slightly taller than the row, for example `[id^="sec-"]{scroll-margin-top:56px}`, so its heading is not hidden under it.

## Board page API

A Board's HTML runs in a sandbox with no network, so it reads and writes its own items through `window.nuphos.board`. Use it instead of `fetch`. The calls act as the signed-in viewer and reach only that Board's items.

```js
const board = window.nuphos.board
board.id                                   // this Board's ID (see timing note below)
board.theme                                // 'light' or 'dark' (see timing note below)
await board.items.list()                   // [{ id, version, data }, ...]
await board.items.get(id)                  // one item; error code 'not_found' if missing
await board.items.create(data)             // returns the new item
await board.items.update(id, version, data) // replaces data; returns the item
await board.items.remove(id, version)      // resolves to null
const off = board.onChange((items) => render(items)) // full item list after any change
board.onTheme((theme) => {})               // 'light' or 'dark'; each returns an unsubscribe function
```

- `data` must be a JSON object. The page cannot make any other call to the server.
- A rejected call is an `Error` with a `code`: `invalid_request` for a bad argument, `rate_limited` after 60 writes in a minute, `not_found`, `board_item_conflict` when `version` is stale (re-read, merge, retry), or the server's own error code, such as `board_item_limit`.
- The server enforces these limits: an item's data fits in 16 KiB (a runner's own result can be larger) and a Board holds up to 200 items. Board HTML is at most 500,000 characters.
- Timing: calls made at load wait until the host connects. On Desktop `board.id` and `board.theme` start as `null` and `'light'` and take their real values only after the page's `load` event, so render from `await board.items.list()` and read `id` and `theme` after it resolves. iOS sets them up front. `onChange` and `onTheme` report only later changes, never the initial state. The theme is mirrored in `document.documentElement.dataset.theme`. A call can also reject with `bridge_unavailable` on iOS.
- The page's CSP allows inline scripts and styles and `data:` or `blob:` images and fonts only. Forms, frames and navigation are blocked.
- The page cannot open a window itself. On Desktop, an `http(s)` link the viewer clicks, `target="_blank"` included, or `window.open(url)` called from that click opens in their browser. `window.open` always returns `null`, so do not treat `null` as a failure or add a copy-the-link fallback.

## Runners

The page itself has no network. To show live data, add a runner: a script that runs on a schedule or on request and writes what it emits into one Board item, whose ID is the runner's ID. The page reads that item like any other. A runner runs exactly like a Dashboard panel script: on one of its author's own computers or the team's computers from Nuphos, as an ES module with the same `params`, `nuphos` and `emit` globals, the same read-only GET-only token, and the same 5-minute limit. Load the `nuphos-dashboards` skill for the full script contract and for fetching connected-account data. Differences from a panel:

- `params` is `{ teamId, boardId, runnerId }`. There is no view range, so compute any time window in the script.
- The payload can be any JSON value; there is no `kind`. The item holds `{ output, ranAt }`. A runner's result has the same size limit as a panel's (512 KiB by default), so it can exceed the 16 KiB cap on items you write yourself; you cannot write such an item back through the items API.
- A failed run keeps the previous `output` and adds `error: { kind, message }` to the same item, for example `timeout`, `oversize`, `invalid_output`, `runtime_unavailable` or `author_unavailable`. The next successful run clears it.
- `cadence` is `daily`, `weekly`, `monthly` or `null` (manual only). Scheduled runs use the Dashboard slots: 00:00 UTC each day, each Monday, or the first of each month.

```bash
bash "$SCRIPT" "$TEAM_ID" GET "/$BOARD_ID/runners"
bash "$SCRIPT" "$TEAM_ID" POST "/$BOARD_ID/runners" @runner.json
bash "$SCRIPT" "$TEAM_ID" PATCH "/$BOARD_ID/runners/$RUNNER_ID" '{"cadence":null}'
bash "$SCRIPT" "$TEAM_ID" POST "/$BOARD_ID/runners/$RUNNER_ID/run"
bash "$SCRIPT" "$TEAM_ID" DELETE "/$BOARD_ID/runners/$RUNNER_ID"
```

- Create with `{"code":"...","cadence":"daily","credentialAccess":{"awsRoleIds":["..."]}}`; only `code` is required. Creating also creates the runner's empty item (`{}`), but does not run it: call `/run` once to fill it. `/run` answers 202 and the item changes when the run ends; `board_runner_running` (409) means one is already in flight.
- A runner runs with the access of whoever last saved it, so saving one makes you its author. `credentialAccess` is checked against your own access and, in a conversation, against what the conversation holds; `null` on PATCH restores the default. Absent means what a new conversation gets.
- Deleting a runner deletes its item. A Board holds up to 25 runners. Whoever can open the board can list its runners. Reading their code, saving, running or deleting one takes edit access to the board and an editor or administrator role, and a runner runs only while its author still has both.

Starter page that shows every runner item as a number, a table or a bar chart, with its last error:

```html
<!doctype html><meta charset="utf-8">
<style>body{font:14px system-ui;margin:16px}.card{border:1px solid #8884;border-radius:8px;padding:12px;margin:8px 0}
.err{color:#c33}.big{font-size:28px;font-weight:600}table{border-collapse:collapse}td,th{padding:2px 8px;text-align:left}</style>
<div id="root">Loading…</div>
<script>
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
function view(out) {
  if (typeof out !== 'object' || out === null) return `<div class="big">${esc(out)}</div>`
  if (out.rows) return `<table><tr>${Object.keys(out.rows[0] ?? {}).map((k) => `<th>${esc(k)}</th>`).join('')}</tr>${
    out.rows.map((r) => `<tr>${Object.values(r).map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</table>`
  if (out.bars) { const max = Math.max(1, ...out.bars.map((b) => b.value))
    return out.bars.map((b) => `<div>${esc(b.label)} <svg width="200" height="10"><rect width="${200 * b.value / max}" height="10" fill="#4a7"/></svg> ${esc(b.value)}</div>`).join('') }
  return `<pre>${esc(JSON.stringify(out, null, 2))}</pre>`
}
function render(items) {
  const runs = items.filter((i) => 'ranAt' in i.data)
  document.getElementById('root').innerHTML = runs.map(({ data }) => `<div class="card">
    ${'output' in data ? view(data.output) : 'No data yet'}
    ${data.error ? `<div class="err">${esc(data.error.kind)}: ${esc(data.error.message)}</div>` : ''}
    <small>Updated ${esc(new Date(data.ranAt).toLocaleString())}</small></div>`).join('') || 'No runner has run yet.'
}
window.nuphos.board.items.list().then(render)
window.nuphos.board.onChange(render)
</script>
```

For this page, a runner emits a bare number or string, `{ rows: [{...}] }` for a table, or `{ bars: [{ label, value }] }` for a chart.

## Visibility

A board is `team` (the default: the whole team sees it and team roles decide who edits), `private` (only the member who holds it) or `members` (the holder plus the members named in `members`, each with `view` or `edit`). The holder is the member who created the board or last changed its sharing. An administrator holds a board whose holder left the team or that has none.

```bash
bash "$SCRIPT" "$TEAM_ID" POST '' '{"title":"Draft","html":"<!doctype html>...","visibility":"private"}'
bash "$SCRIPT" "$TEAM_ID" PATCH "/$BOARD_ID" "{\"visibility\":\"members\",\"members\":[{\"userId\":\"$USER_ID\",\"access\":\"edit\"}]}"
bash "$SCRIPT" "$TEAM_ID" PATCH "/$BOARD_ID" '{"visibility":"team"}'
```

- Every board carries `visibility`, `createdBy` (the holder, or null), `members`, your own `access` (`view` or `edit`) and `canShare`. Change sharing only when `canShare` is true: that takes the holder, and sharing with the whole team, or changing who sees a board that is the team's now, also takes an editor or administrator role.
- Any member can create a `private` or `members` board. A `team` board takes an editor or administrator role.
- `members` is the whole list, so send every member to keep. Each must be a current team member other than you. Sending `members` with another visibility returns HTTP 400 with `board_members_invalid`.
- On a `private` or `members` board the holder can change the page and items whatever their team role. An `edit` member can too when they are an Editor or Administrator; the grant does not lift a Viewer above reading. Only the holder can delete it.
- A board you can't open is absent from the list and returns HTTP 404 with `board_not_found`. You act as the owner of this conversation, so you reach exactly the boards they can open.

## Folders

Team folders have one level. Viewers can list folders. Editors and administrators can create, rename, delete empty folders, and place boards in them.

```bash
bash "$SCRIPT" "$TEAM_ID" GET /board-folders
bash "$SCRIPT" "$TEAM_ID" POST /board-folders '{"name":"Planning"}'
bash "$SCRIPT" "$TEAM_ID" PATCH "/board-folders/$FOLDER_ID" '{"name":"Roadmap"}'
bash "$SCRIPT" "$TEAM_ID" PATCH "/$BOARD_ID" "{\"folderId\":\"$FOLDER_ID\"}"
bash "$SCRIPT" "$TEAM_ID" PATCH "/$BOARD_ID" '{"folderId":null}'
bash "$SCRIPT" "$TEAM_ID" DELETE "/board-folders/$FOLDER_ID"
```

Use the folder ID from the list or create response. A board can also be created with a `folderId`. Omit the field to keep its placement on PATCH, or set it to null to move the board to the top level. A duplicate folder name returns HTTP 409 with `folder_name_conflict`. If deletion returns `folder_not_empty`, list the boards and move the remaining boards before retrying.

## Order and pins

The sidebar order and pins are shared by the whole team. Viewers see them; editors and administrators change them. Move one board or folder at a time: `before` is the ID of the board or folder it should come before in the same list, or null for the end.

```bash
bash "$SCRIPT" "$TEAM_ID" PUT "/$BOARD_ID/position" "{\"before\":\"$OTHER_ID\"}"
bash "$SCRIPT" "$TEAM_ID" PUT "/$BOARD_ID/position" "{\"folderId\":\"$FOLDER_ID\",\"before\":null}"
bash "$SCRIPT" "$TEAM_ID" PUT "/board-folders/$FOLDER_ID/position" '{"before":null}'
bash "$SCRIPT" "$TEAM_ID" PUT "/$BOARD_ID/pin"
bash "$SCRIPT" "$TEAM_ID" DELETE "/$BOARD_ID/pin"
```

Folders and the boards in no folder share the top-level list; each folder has its own list. Lists read by `position` ascending, and entries whose `position` is null follow in the default order: folders first, then by name. Pinned boards have a `pinnedAt` time; list them by it, oldest first. A `folderId` in the position body moves the board into that folder (null for the top level) at that place; moving it with PATCH `folderId` puts it at the end of its new list. On HTTP 409 with `board_order_stale`, list boards and folders again and retry with a current `before`.
