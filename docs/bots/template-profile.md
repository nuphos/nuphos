# Bot template bundle profile

The backend accepts a template profile through the existing authenticated Bot bundle preview/apply routes. This is the import foundation for #3736, not a public catalog or a new creation UI.

Use `format: "nuphos-bot-bundle"`, bundle `version: 1`, and this source:

```json
{"application":"nuphos-template","templateId":"research-desk","version":"1.0.0"}
```

The source version and each skill's `version` use numeric `major.minor.patch`. Template IDs and provider references use lowercase, hyphen-separated keys. The profile accepts exactly one Bot, no chats, no memories, and no working-file declarations. Avatar assets and complete skill directories still use the existing archive admission and secret-scanning rules. Each template skill must declare its package version and include its directory, including `SKILL.md`, scripts, references and assets. Declaring a version does not prove a package is maintained or trusted.

The Bot may carry an optional `greeting`, 1–2000 characters of text it says first in its new private chat.

Optional top-level `requirements` describe dependencies only:

```json
[{"provider":"github","required":true,"reason":"Read repository issues"}]
```

No authenticated connection IDs, runtime/model bindings, or extra fields are accepted. Requirements are returned in the preview manifest and recorded in the Bot's `botTemplate` attribution for later guided setup. This stage does not resolve connection eligibility or claim the Bot is ready. Package provenance, catalog origin allowlisting, connection resolution, setup cards and public-page handoff are subsequent work. An uploaded source label is attribution, not verification that the bundle came from Nuphos.

Preview stages bytes and does not create a Bot. Apply persists template ID/version/requirements on the owned Bot and always creates template schedules disabled, even when both the apply selection and the source routine request activation. Existing authorization, destination checks and archive limits remain in force. Unsupported schedules are reported through the existing warnings. When the Bot has a `greeting`, apply posts it once, in the Bot's name, as the first message of the Bot's private chat. A retried apply does not post it again. That message's metadata lists the Triggers the apply created as `createdTriggers: [{ id, name }]`, so a client can name and link them.

Imported Bots start in Full Access, whatever their source, because a person chose to import them; the owner can switch one to Auto Mode in the Bot. A bundle cannot set the mode. Skills from the file belong to the imported Bot: they load on its owner's turns in that Bot's conversation and in the Tasks the Bot opens itself, beside the owner's personal skills and the team's. A Task opened by one of those Tasks does not load them. This applies to Claude Code runtimes only: other runtimes, such as Codex, receive neither these skills nor the owner's personal skills. A skill keeps its name from the file, and there it wins over a personal skill of the same name; a name Nuphos uses itself becomes `imported-<name>`.

Preview refuses instructions or schedule prompts that name a file the bundle lacks (`400 missing_file_reference`) or that exceed 8,000 characters once file paths are filled in (`400 import_text_too_long`), so an accepted bundle has text that apply can use. When apply fails partway through a Bot or a chat, it removes the records that attempt created: the Bot, its skills, schedules, memories and private chat. Working files already delivered to the computer stay there, and a retry uses them again. When a retry fails on a Bot that an earlier apply completed, the skills, schedules and photo that Bot already had stay.

Apply retries use the same batch's preallocated destination IDs. A deliberate new copy uses the existing `copyId` preview option; template ID/version are not a global uniqueness constraint. Grok Bot bundles are imported the same way.

## Bot export profile

A Bot exported by its owner uses the same `format` and `version` with this source:

```json
{"application":"nuphos-bot","exportedAt":"2026-12-27T00:00:00Z"}
```

It accepts exactly one Bot and no chats, memories, working files, greeting or `requirements`. Skills do not need a package version. A Trigger that cannot be exported as a schedule is listed in `manualTasks` with its name and reason, and an empty `prompt`. A manual task may also carry a stable `code` and up to 10 `values` for a client that words the reason itself; `reason` is always a sentence that can be shown as it is, and is what a client shows for a code it does not know.

Imported schedules are always created disabled, whatever the bundle or the apply selection asks for. This is the default for every source: only a `grok-bot` bundle can start its schedules, and only when the importer also confirms it. The source label is not verified, so a client must not treat it as proof of origin.

Servers without this profile refuse the bundle with `400 invalid_bot_bundle` and create nothing. Update the destination server before importing.

## Changing the format

Every object in the manifest is strict: a server refuses a field it does not know.

- A new field is optional, and the writer leaves it out when it is empty. A bundle that does not use it still imports on every server that reads the same version.
- Any other change raises `version`: a required field, a new meaning, or a field an older server must not miss.

A server refuses a later version with `400 unsupported_bundle_version`, which is separate from `invalid_bot_bundle`. Any other value of `version` is a broken bundle.
