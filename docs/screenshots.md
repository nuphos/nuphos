# Docs screenshots

The Nuphos app screenshots on the docs site live in `apps/docs/images/shots/`,
created when `scripts/docs-shots.sh` writes into `apps/docs` (`apps/docs/mint.json`
now exists; pass `[out]` to write elsewhere).
`scripts/docs-shots.sh` takes them from the real Desktop app, signed in to a
backend on loopback that holds a made-up team. Do not edit that folder by hand:
a full run empties it and takes every shot again.

## Running

Run inside the shots shell, which has Bun, Node, Electron, MongoDB, `avifenc`
and the fonts. Install the repository's dependencies first (`bun install` at the
root and in `apps/backend`, `pnpm install` in `apps/desktop`).

```sh
nix develop path:scripts/shots
bash scripts/docs-shots.sh                                  # every shot into apps/docs
bash scripts/docs-shots.sh docs /tmp/shots                  # somewhere else
bash scripts/docs-shots.sh docs /tmp/shots -- -g members-   # only matching shots
```

On Linux without `DISPLAY`, `scripts/docs-shots.sh` wraps Playwright in `xvfb-run -a -s '-screen 0 1600x1000x24 -dpi 96'` automatically; if you invoke `xvfb-run` yourself, keep `-dpi 96` so Xvfb does not default to 100 DPI and scale Electron shots.

- Arguments after `--` go to Playwright. A run limited this way leaves the
  other images in place.
- Every run takes each shot in both themes.
- A failed run prints `Kept <dir>` and keeps the backend logs and PNGs there.
- Playwright's own results go to `target/docs-shots-results`.

## How it works

- `scripts/shots/setup.ts` runs once per run:
  - starts MongoDB and the backend on loopback ports
  - seeds the team (`seed.ts`)
  - starts Desktop and signs in
- Each test reaches that window over CDP (`fixtures.ts`).
- Before a test, the fixture fixes the window:
  - 1440×900 CSS pixels at device scale 2
  - UTC, reduced motion
  - the project's locale and theme
- `scripts/shots/sets.ts` names the image set, where its images go, the scale
  and the size budget.
- `scripts/shots/docs.ts` holds one test per shot. The test's title is the
  shot's id.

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
- **Waiting.** Wait for a role or text to appear, never for a fixed time.
  Reduced motion still leaves CSS transitions running, so `shot` finishes them before capturing.
- **Background.** `alone: true` covers the page behind a dialog with the
  window's background, instead of the dimmed page.

Run a new shot twice and check that the files match.

## Adding a shot

1. Pick an id in kebab-case, such as `members-invite-roles`.
2. Add a test with that title to `scripts/shots/docs.ts`.
   - Find elements by role and accessible name, as a user would.
   - If the screen needs data the team lacks, add it to `seed.ts` through the
     backend's REST API.
3. Call `shot(locator, options)` once, on the smallest element that tells the story.
   - `pad`: CSS pixels kept around it. The default is 24.
   - `blank`: elements whose text changes between runs.
   - `alone`: hide what is behind it.
   - `hide`: elements to leave out altogether, as if they were not there.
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
