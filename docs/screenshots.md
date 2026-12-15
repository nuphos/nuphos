# Docs screenshots

The Nuphos app screenshots on the docs site live in `apps/docs/images/shots/`,
created when `scripts/docs-shots.sh` writes into `apps/docs` (`apps/docs/docs.json`
now exists; pass `[out]` to write elsewhere). The Chinese pages' shots go to
`apps/docs/zh-Hant/images/shots/` and `apps/docs/zh-Hans/images/shots/`.
`scripts/docs-shots.sh` takes them from the real Desktop app, signed in to a
backend on loopback that holds a made-up team. Do not edit that folder by hand:
a full run empties it and takes every shot again.

## Running

Run inside the shots shell, which has Bun, Node, Electron, MongoDB, `avifenc`
and the fonts. Install the repository's dependencies first (`bun install` at the
root and in `apps/backend`, `pnpm install` in `apps/desktop`). Then stage
the local runtime with `pnpm local-runtime:prepare` in `apps/desktop`. It
builds `openab` with Rust, which the shots shell does not have, so bring a
toolchain. Without the bundle the onboarding runtime list shows every runtime
as unavailable instead of offering to install it.

```sh
nix develop path:scripts/shots
bash scripts/docs-shots.sh                                  # every shot into apps/docs
bash scripts/docs-shots.sh docs /tmp/shots                  # somewhere else
bash scripts/docs-shots.sh docs /tmp/shots -- -g members-   # only matching shots
```

On Linux without `DISPLAY`, `scripts/docs-shots.sh` wraps Playwright in `xvfb-run -a -s '-screen 0 1600x1000x24 -dpi 96'` automatically; if you invoke `xvfb-run` yourself, keep `-dpi 96` so Xvfb does not default to 100 DPI and scale Electron shots.

- Arguments after `--` go to Playwright. A run limited this way leaves the
  other images in place.
- Every run takes each shot in both themes and in every locale of the set:
  `en`, `zh-TW` and `zh-CN`, the app's own locale codes. `DOCS_SHOTS_LOCALES=zh-TW`
  takes only some of them. The tests find what they press by the app's text in
  the shot's locale, with `t()` from `scripts/shots/i18n.ts`.
- A failed run prints `Kept <dir>` and keeps the backend logs and PNGs there.
- Playwright's own results go to `target/docs-shots-results`.

## Running in CI

Without a Linux machine, run the `Docs shots` workflow
(`.github/workflows/docs-shots.yml`) on a hosted runner instead. It runs the
same script in the same shell, and uploads the images as artifacts rather than
committing them.

```sh
gh workflow run docs-shots.yml --ref <branch>               # every shot
gh workflow run docs-shots.yml --ref <branch> \
  -f locales=zh-TW,zh-CN -f grep='(^| )(members-list)$'      # only some
gh run list --workflow docs-shots.yml --limit 3             # find the run
gh run watch <run-id>
gh run download <run-id> -n docs-shots -D /tmp/docs-shots    # the AVIFs
gh run download <run-id> -n docs-shots-previews -D /tmp/previews
```

- `locales` takes some of `en`, `zh-TW` and `zh-CN`, comma-separated; empty
  takes them all.
- `grep` is Playwright's `-g`. It matches the whole title path, so anchor the
  ids as above to take only those shots.
- `workers` is Playwright's `--workers`, 1 to 4, and defaults to 1.
- `docs-shots` holds the AVIFs laid out as in `apps/docs`, with the Chinese ones
  under `zh-Hant/` and `zh-Hans/`. Copy them into `apps/docs` to commit them.
  It is kept for 14 days.
- `docs-shots-previews` holds a PNG of each light shot, for a look in any
  browser. It is kept for 7 days.
- A failed run uploads `docs-shots-results` instead: Playwright's results and
  the `Kept <dir>` with the backend logs and PNGs.

## How it works

- `scripts/shots/setup.ts` runs once per run:
  - starts MongoDB and the backend on loopback ports
  - seeds the team (`seed.ts`), and the people in no team yet whom the
    first-run shots sign in as (`seed-guests.ts`)
  - starts Desktop and signs in
- Each test reaches that window over CDP (`fixtures.ts`).
- Before a test, the fixture fixes the window:
  - 1440×900 CSS pixels at device scale 2
  - UTC, reduced motion
  - the project's locale and theme
- `scripts/shots/sets.ts` names the image set, where its images go, the scale
  and the size budget.
- `scripts/shots/docs.ts` and the `docs-*.ts` files hold one test per shot,
  grouped by area. The test's title is the shot's id. `nav.ts` has the ways
  around the window they share.

## Keeping shots the same on every run

A shot should come out byte for byte the same on every run, so a pull request
shows only screens that really changed.

- **Time.** `DOCS_SHOTS_NOW` (default `2026-11-02T09:00:00Z`) is "now". It is
  `NOW` in `sets.ts`.
  - The fixture stops the window's clock there with `page.clock`, so relative
    times and dates the app works out read the same.
  - The seed writes the times no route lets it set, such as a post's or when a
    computer was last online, relative to `NOW`, straight into the database.
  - Times the backend sends are real, such as when a member joined. Keep them out
    of the frame, or hide them with the `blank` option: their text goes, their
    space stays.
- **Data.** Only the seeded, made-up team appears: Acme Studio, people at
  `example.com`. Never use real names, customers or accounts. Random ids stay out
  of the frame.
  - The computer Desktop runs on is renamed, so the machine's host name never
    shows. Its live CPU, memory and disk figures change, so leave its card out
    with the `hide` option.
  - The seed's other computers are fakes: the server stays connected until the
    run ends, and the laptop goes offline once its Bot is made.
  - The team's Box and Slack workspace live in the e2e stand-ins for instabox
    and Slack that the setup starts. Nothing reaches either service.
  - The backend's sweep that archives idle conversations is off, as the seeded
    ones are dated weeks before the run.
- **State.** Every test shares one team, in both themes. A test fills in a
  form or opens a menu, but never saves or picks, so the next shot sees the
  team as seeded. The window's local storage, where the app keeps the chat it
  last opened and such, starts each shot as it was once signed in. The window
  takes the set's scale before each reload, so the page is laid out and drawn
  at it from the first frame. Set only after, text came out a device pixel off
  on some runs.
  The first-run shots (`docs-first-run.ts`) sign the window out, or in as a
  newcomer, through `accounts.ts`, which signs the owner back in after each.
  Signing the owner back in after a sign-out spends one of the ten email codes
  the backend allows an address a day. Each run starts a new database, so the
  count starts over.
- **Waiting.** Wait for a role or text to appear, never for a fixed time.
  Reduced motion still leaves CSS transitions running, so `shot` jumps each one
  to its end before it takes the picture. Motion run by script, such as the
  greeting's words or a computer turning open, it waits out: it shoots once
  the window has not changed for half a second, and warns if that never
  happens. It also hides the text caret, which blinks, and shoots again until
  two pictures in a row match.
- **Pointer.** `shot` first moves the pointer to the window's top-left corner,
  as Chromium updates what is hovered late, so a shot would catch the button
  the last click left hovered or not. A shot of a hover passes `hover: true`
  to keep the pointer where the test put it.
- **Background.** `alone: true` covers the page behind a dialog with the
  window's background, instead of the dimmed page. Behind a menu or a table
  too, it hides what the page shows around them.

Run a new shot twice and check that the files match.

## Adding a shot

1. Pick an id in kebab-case, such as `members-invite-roles`.
2. Add a test with that title to `scripts/shots/docs.ts`, or to the
   `docs-*.ts` file of its area.
   - Find elements by role and accessible name, as a user would.
   - If the screen needs data the team lacks, add it to `seed.ts` through the
     backend's REST API.
3. Call `shot(locator, options)` once, on the smallest element that tells the story.
   - `pad`: CSS pixels kept around it. The default is 24.
   - `blank`: elements whose text changes between runs.
   - `alone`: hide what is behind it.
   - `hide`: elements to leave out altogether, as if they were not there.
   - `with`: elements shot along with it, such as the menu it opened. `alone`
     keeps them too.
4. Run `scripts/docs-shots.sh docs /tmp/shots -- -g <id>`. Look at both images.
5. Use the shot in a page:

```mdx
<Frame caption="Invite a teammate and pick their role.">
  <img className="block dark:hidden" src="/images/shots/members-invite-roles-light.avif" alt="The Invite member dialog with Editor selected" />
  <img className="hidden dark:block" src="/images/shots/members-invite-roles-dark.avif" alt="The Invite member dialog with Editor selected" />
</Frame>
```

Write `src="…"` as a plain string. The docs check only follows those.

## Format and size

- Each shot is two files, `<id>-light.avif` and `<id>-dark.avif`, at twice the
  CSS size.
- The script encodes AVIF with 4:4:4 chroma.
- It lowers the quality from 70 in steps, down to 40, until a file fits 150 KB.
- It fails if a file still does not fit. Shoot a smaller element rather than
  raise the budget.
- Screens outside the app, such as an OS dialog or a sign-in page, are not
  taken here. They go in `apps/docs/images/manual/` as PNG.
