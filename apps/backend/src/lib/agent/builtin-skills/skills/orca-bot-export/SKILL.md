---
name: orca-bot-export
description: "Prepare a portable Nuphos Bot bundle from bots in Orca."
---

# Prepare a Nuphos Bot bundle from Orca

Run these instructions with an agent in Orca, on the computer that holds the
bot's folder. The output is a ZIP that the person reviews in Nuphos. You do not
sign in to Nuphos, reconnect an integration, or transmit anything to a server.

Only read. Do not change, pause or delete a bot, an automation or a file, and do
not open Orca's own databases or scan the rest of the computer.

## Choose what moves

Run `orca bot list --json` and let the person choose the bots by name. If the
result has `unreachable` entries, or any command fails, say the list is
incomplete. Never report something you could not read as empty.

A bot's folder is the directory under `~/.orca/bots/` whose `bot.json` has the
bot's `id`. Ask separately whether to include its other working files, showing
the approximate count and bytes first, and whether to include memories, showing
them so the person picks each one. Both are off unless the person says yes.

## Collect each chosen bot

- **Name**: from `orca bot list`.
- **Instructions**: `SOUL.md`. If it is over 8,000 characters, stop and ask the
  person to shorten it. Do not shorten or summarize it yourself.
- **Skills**: each folder under `skills/` that has a `SKILL.md`.
- **Memories** (only the ones picked): entries of `MEMORY.md` and `memory/*.md`,
  each at most 500 characters.
- **Files** (only if agreed): the other files in the folder. Leave out
  `bot.json`, `AGENTS.md`, `CLAUDE.md`, `SOUL.md`, `MEMORY.md`, `memory/`,
  `skills/`, `.orca/`, `.agents/`, `.claude/`, environment files and links.
- **Portrait**: include only a real PNG file. An Orca mascot code such as
  `mascot:H1` is not an image, so omit `avatar`.

## Schedules

Run `orca automations list --json` and keep only the entries whose `bot.botId`
is a chosen bot's `id`. It lists every bot's automations, so filter each time.

An automation becomes a schedule when its trigger is one of these:

- a five-field cron expression
- a daily rule that names only the hour and minute, such as
  `FREQ=DAILY;BYHOUR=9;BYMINUTE=0`, which is `M H * * *`
- an hourly rule that names only the minute, such as `FREQ=HOURLY;BYMINUTE=0`,
  which is `M * * * *`
- a weekly rule that names only the days, hour and minute

Check `rrule`, `dtstart`, `on` and `once` before converting. An entry whose
`dtstart` is in the year 9999 starts only on events, even though its `rrule`
looks like a daily rule. It is never a cron schedule.

Write each schedule as five-field cron, with its own `timezone`; if it has none,
write the IANA time zone of the computer that runs it. Set `requestedEnabled` to
its current `enabled` value. Nuphos creates every imported Orca schedule
disabled.

Everything else goes to `manualTasks` with a short reason: one-off waits,
automations with a `precheck` command, event triggers, intervals and rules you
cannot convert exactly. If `orphanCount` is above zero, add one manual task that
says how many automations could not be matched to a bot.

Run `orca bot tools --bot <name> --json`. For each of the bot's own MCP servers,
add a manual task named `MCP server: <name>` with the reason "Add and sign in to
this MCP server in Nuphos." Copy the name only, never its command, URL or
environment. Never read `.orca/bot-tools.json`.

## Unfinished items (optional)

Offer this only if the person asks for a handoff of open work. Read
`orca bot item list --bot <name> --json`, follow `nextCursor` with `--cursor`
until there is none, and open each with `orca bot item show`. Write a short
`handoff.md` of what is still open, without private details, show it to the
person, and include it as a file only if they agree. If you cannot read every
item, say so inside the file.

## Keep accounts out of the bundle

Do not collect access tokens, cookies, passwords, SSH keys, provider sign-ins,
connector credentials or environment files. Do not include chat history or run
history. Check instructions, skill files, memories, filenames, prompts and
working files for secrets. Replace only the secret value itself with
`[removed: reconnect in Nuphos]`, leaving the surrounding quotes and syntax as
they were, and tell the person which files changed. Your check does not prove
that nothing secret remains.

## Write the format

Build a ZIP with `manifest.json` at its root. All keys use lowercase letters,
numbers and internal hyphens, at most 64 characters. Do not use account or
session IDs as keys.

```json
{
  "format": "nuphos-bot-bundle",
  "version": 1,
  "source": { "application": "orca", "exportedAt": "2026-12-31T00:00:00Z" },
  "bots": [{
    "key": "triage",
    "name": "Triage",
    "instructions": "Sort new reports, using {{file:runbook.md}}.",
    "skills": [{ "key": "triage", "directory": "skills/triage" }],
    "memories": ["Reply in English."],
    "files": [{ "path": "files/triage/runbook.md", "destination": "runbook.md" }],
    "schedules": [{
      "key": "daily-triage",
      "name": "Daily triage",
      "prompt": "Sort yesterday's reports.",
      "requestedEnabled": true,
      "timeZone": "Asia/Taipei",
      "schedule": { "kind": "cron", "expression": "0 9 * * 1-5" }
    }],
    "manualTasks": [{
      "name": "demo-precheck",
      "prompt": "Check the queue.",
      "reason": "Has a precheck command."
    }]
  }]
}
```

Use an actual ISO-8601 timestamp with an offset, and do not add a `greeting`.
Empty lists may be omitted. Every declared file must exist, and the ZIP holds no
undeclared file. Skill folders contain `SKILL.md` and their support files. Paths
and destinations are relative, use `/`, and have no drive prefix, empty segment,
`.` or `..`. Replace an exported file's absolute path in instructions and prompts
with `{{file:destination}}`; list other absolute paths as manual setup.

Names have at most 120 characters, instructions and prompts 8,000. At most 100
bots, and 100 memories, 64 skills and 64 schedules per bot. Keep the ZIP below
100 MB, expanded content below 500 MiB, each file below 25 MiB and entries below
10,000. PNG portraits are at most 512 KiB and 2048 pixels on either side.

Write the ZIP under a temporary filename, then rename it. Report where it is,
what it holds, what you left out and why, and anything you could not read. Tell
the person to review it in Nuphos, and to turn off the matching automations in
Orca before turning schedules on in Nuphos. Do not say the move is complete.
