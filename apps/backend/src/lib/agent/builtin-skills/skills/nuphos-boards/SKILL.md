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
