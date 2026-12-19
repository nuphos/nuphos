---
name: trello
description: "Manage Trello boards, lists, cards, labels, checklists, members and attachments."
---

# Trello

Use only a binding listed in this conversation's selected credentials. Nuphos
checks team membership, binding ACL, active execution actor, session selection
and connected-account ownership before each call. Composio holds the Trello grant;
no provider credential or Composio API key is handed to the agent.

```bash
printf '%s' '{"idMember":"me"}' | bash skills/trello/scripts/composio.sh TEAM_ID BINDING_ID TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER
```

Arguments are JSON on stdin. Supported tools (version `20261211_00`):

## Read tools

- `TRELLO_GET_MEMBERS_BY_ID_MEMBER` (`idMember`, use `me`)
- `TRELLO_GET_MEMBERS_BOARDS_BY_ID_MEMBER` (`idMember`)
- `TRELLO_GET_BOARDS_BY_ID_BOARD`, `TRELLO_GET_BOARDS_LISTS_BY_ID_BOARD`, `TRELLO_GET_BOARDS_CARDS_BY_ID_BOARD` (`idBoard`)
- `TRELLO_GET_BOARDS_LABELS_BY_ID_BOARD`, `TRELLO_GET_BOARDS_MEMBERS_BY_ID_BOARD`, `TRELLO_GET_BOARDS_CHECKLISTS_BY_ID_BOARD` (`idBoard`)
- `TRELLO_GET_LISTS_CARDS_BY_ID_LIST` (`idList`)
- `TRELLO_GET_CARDS_BY_ID_CARD`, `TRELLO_GET_CARDS_ACTIONS_BY_ID_CARD`, `TRELLO_GET_CARDS_CHECKLISTS_BY_ID_CARD`, `TRELLO_GET_CARDS_MEMBERS_BY_ID_CARD`, `TRELLO_GET_CARDS_ATTACHMENTS_BY_ID_CARD` (`idCard`)
- `TRELLO_GET_CHECKLISTS_BY_ID_CHECKLIST` (`idChecklist`)
- `TRELLO_GET_SEARCH` (`query`, optional `modelTypes`, `cards_limit`, `boards_limit`, `partial`)

## Write tools

| Tool suffix                                              | Required                                         | Optional                                                    |
| -------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------- |
| `ADD_BOARDS`                                             | `name`                                           | `desc`, `idOrganization`                                    |
| `UPDATE_BOARDS_BY_ID_BOARD`                              | `idBoard`                                        | `name`, `desc`, `closed`                                    |
| `ADD_LISTS`                                              | `name`, `idBoard`                                | `pos`                                                       |
| `UPDATE_LISTS_BY_ID_LIST`                                | `idList`                                         | `name`, `closed`, `pos`                                     |
| `ADD_CARDS`                                              | `name`, `idList`                                 | `desc`, `due`, `pos`, `idLabels`, `idMembers`               |
| `UPDATE_CARDS_BY_ID_CARD`                                | `idCard`                                         | `name`, `desc`, `closed`, `due`, `pos`, `idList`, `idLabels`, `idMembers` |
| `UPDATE_CARDS_ID_LIST_BY_ID_CARD`                        | `idCard`, `value` (destination list ID)          | —                                                           |
| `DELETE_CARDS_BY_ID_CARD`                                | `idCard`                                         | —                                                           |
| `ADD_CARDS_ACTIONS_COMMENTS_BY_ID_CARD`                  | `idCard`, `text`                                 | —                                                           |
| `UPDATE_CARDS_ACTIONS_COMMENTS_BY_ID_CARD_BY_ID_ACTION`  | `idCard`, `idAction`, `text`                     | —                                                           |
| `UPDATE_CARDS_ID_MEMBERS_BY_ID_CARD`                     | `idCard`, `value` (comma-separated member IDs)   | —                                                           |
| `ADD_LABELS`                                             | `idBoard`, `name`                                | `color`                                                     |
| `UPDATE_LABELS_BY_ID_LABEL`                              | `idLabel`                                        | `name`, `color`                                             |
| `DELETE_LABELS_BY_ID_LABEL`                              | `idLabel`                                        | —                                                           |
| `ADD_CARDS_ID_LABELS_BY_ID_CARD`                         | `idCard`, `value` (label ID)                     | —                                                           |
| `REMOVE_LABEL_FROM_CARD`                                 | `idCard`, `idLabel`                              | —                                                           |
| `ADD_CARDS_CHECKLISTS_BY_ID_CARD`                        | `idCard`, `name`                                 | `idChecklistSource`                                         |
| `UPDATE_CHECKLISTS_BY_ID_CHECKLIST`                      | `idChecklist`                                    | `name`, `pos`                                               |
| `DELETE_CARD_CHECKLIST`                                  | `idCard`, `idChecklist`                          | —                                                           |
| `ADD_CHECKLISTS_CHECK_ITEMS_BY_ID_CHECKLIST`             | `idChecklist`, `name`                            | `pos`, `checked`                                            |
| `UPDATE_CHECKLIST_ITEM_BY_IDS`                           | `idCard`, `idChecklistCurrent`, `idCheckItem`    | `name`, `state` (`complete`/`incomplete`), `pos`            |
| `DELETE_CHECKLIST_ITEM`                                  | `idChecklist`, `idCheckItem`                     | —                                                           |
| `ADD_CARDS_ATTACHMENTS_BY_ID_CARD`                       | `idCard`, `url` (public `https://` URL)          | `name`                                                      |
| `DELETE_CARD_ATTACHMENT`                                 | `idCard`, `idAttachment`                         | —                                                           |

Tokens, webhooks, Power-Ups, board deletion, board visibility/permission
changes, and board/organization membership management remain refused with
`400 trello_tool_not_allowed`.

## Safe usage

- Read before changing a card. Writes need a request for that specific change;
  never create test cards or public comments.
- Prefer archiving cards (`closed: true`) over permanent deletion. Confirm with
  the user before calling `TRELLO_DELETE_CARDS_BY_ID_CARD`,
  `TRELLO_DELETE_LABELS_BY_ID_LABEL`, `TRELLO_DELETE_CARD_CHECKLIST`, or
  `TRELLO_DELETE_CARD_ATTACHMENT`.
- 401/403 means stop and reconnect/check access, not try another identity. Tool
  availability does not grant permissions: Trello consent and board membership
  still apply.
- Read bounded pages (at most 100 cards per page and 10 pages); use
  `before`/`limit` where supported. Stop on 429 and wait; never automatically
  retry a failed write.
- Use full 24-character hexadecimal resource IDs from read results (`idMember`
  accepts `me` or a full member ID; `idLabels`/`idMembers`/`value` accept
  comma-separated 24-hex IDs). Dates use ISO 8601, `closed`/`checked` are
  booleans, and `pos` is `top`/`bottom` or a nonnegative number.

Disconnect removes the Nuphos binding and deletes its Composio connection. This
is distinct from revoking the provider grant in Trello. Do not claim that an
upstream grant was revoked unless that separate operation was verified.

Official references:
https://docs.composio.dev/toolkits/trello
https://docs.composio.dev/kb/guide/toolkits-trello
https://developer.atlassian.com/cloud/trello/guides/rest-api/rate-limits/
