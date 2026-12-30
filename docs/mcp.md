# External MCP tools

Connect an MCP client to `POST /mcp` using its authenticated session, MCP OAuth token or CLI token. A Bot's agent token (from `POST /auth/cli-tokens`) acts as that Bot and is held to its team, so its tools reach only that team and the prompts it sends are attributed to the Bot. A token bound to one Bot (`nuphos bots NAME --token`) drives that Bot's own Tasks only: it can ask, check, follow events, stop, manage the waiting queue, and list sessions, all held to Tasks under its Bot. New sessions start as Tasks of that Bot in its permission mode on the Bot's own agent, with no `runtime_id`, `model`, `effort`, `full_access` or `webhook_id`, and it answers preference questions only, so every other card stays with a person, and the asking agent is told the answer is not its owner's. Changing a session, credentials, archiving, webhooks and files are not available to it. The token stops working when its Bot is archived or no longer a Bot. A personal CLI token acts as its person. An app authorized through OAuth also acts as its person: it can answer their questions and approve actions for them, can start Tasks that don't ask before acting, and can turn on Full Access for existing Tasks and Bots. An agent token not bound to a Bot acts for its person but leaves their decisions to them: it does not answer their questions or tool approvals, change Full Access or change a session's credentials with `nuphos_update_credentials`, and a new session it starts with `nuphos_ask` starts without Full Access. `nuphos_list_teams` lists the teams the caller can access. Tools cannot grant access the caller does not have.

Of the waiting queue, a token bound to one Bot lists as its own, and takes back, only the messages that same token sent, so a replacement token does not take back messages sent with the earlier one.

## Select GitHub credentials and identity

Call `nuphos_list_credentials(team_id, session_id)` for available options and the current selection, then `nuphos_update_credentials` with the same team and session IDs:

```json
{
  "team_id": "<team-id>",
  "session_id": "<session-id>",
  "github_installation_ids": ["<installation-id>"],
  "personal_credential_ids": ["github"],
  "team_identity": []
}
```

These three fields mirror the conversation credential picker. Omission preserves their stored value; an explicit `[]` clears them. An absent GitHub installation selection retains all installations available to the caller, while `[]` denies all. Personal credentials must belong to the caller. `team_identity: ["github"]` selects the team App identity; `[]` restores the preference for the caller's personal identity with team fallback. Selecting a personal credential grants standalone access; it is separate from identity preference on a team installation.

The existing cloud and service ID lists still use replacement semantics: an omitted or empty list revokes that category. Other categories the tool cannot name stay unchanged. Invalid list shapes return an error; unavailable IDs are filtered by the same resolver as `PATCH /agent/conversations/:sessionId/credentials`. The effective selection is returned in `enabled_for_session` and applies to the next run. Tasks under a Bot update their Bot's shared selection.
