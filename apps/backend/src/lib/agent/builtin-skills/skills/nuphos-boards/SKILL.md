---
name: nuphos-boards
description: Create and work on team Boards in Nuphos. Read or edit their items and revise their HTML.
---

# Nuphos Boards

Use the team ID supplied by the current conversation and the bundled script. It uses the existing conversation token. Viewers can read. Editors and administrators can write.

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
- Create items with `{"data":{"status":"open"}}`. The server supplies the item ID and starts its version at 1.
- Update replaces the item's JSON data, using `{"version":1,"data":{"status":"done"}}`. Delete an item using `{"version":1}`. On HTTP 409 with code `board_item_conflict`, fetch the latest item, reconcile other edits with your intended change, then retry with its latest version. If it was deleted, preserve your draft and check before recreating it.
- Keep credentials and private session data out of Board HTML and items. Anyone with read access to the team can read them. Write self-contained HTML that can run without network access.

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
- The server enforces these limits: an item's data fits in 16 KiB and a Board holds up to 200 items. Board HTML is at most 500,000 characters.
- Timing: calls made at load wait until the host connects. On Desktop `board.id` and `board.theme` start as `null` and `'light'` and take their real values only after the page's `load` event, so render from `await board.items.list()` and read `id` and `theme` after it resolves. iOS sets them up front. `onChange` and `onTheme` report only later changes, never the initial state. The theme is mirrored in `document.documentElement.dataset.theme`. A call can also reject with `bridge_unavailable` on iOS.
- The page's CSP allows inline scripts and styles and `data:` or `blob:` images and fonts only. Forms, popups, frames and navigation are blocked.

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
