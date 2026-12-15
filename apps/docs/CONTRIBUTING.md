# Contributing to the Nuphos documentation

This directory is the source of the documentation site at
[docs.nuphos.ai](https://docs.nuphos.ai), built with
[Mintlify](https://mintlify.com). Configuration lives in `docs.json`; content
lives in the `.mdx` files.

Thank you for taking the time to improve it. Typo fixes, clearer wording,
corrections to out-of-date steps and new pages are all welcome.

## Before you write

For a typo, a broken link or a step that is clearly wrong, send the pull
request.

For anything larger, such as a new page, a reorganised section or a change to
how a feature is described, open an issue first and say what you want to change
and why. That saves you from writing a page the maintainers would have placed
somewhere else.

If you found a bug in the Nuphos product itself rather than in the docs, open
an [issue](https://github.com/nuphos/nuphos/issues) in the same repository.

## Write for someone new to Nuphos

Assume the reader has never used Nuphos and is not an engineer.

- **Start with the goal.** The first sentence of a page says what it helps the
  reader do.
- **Keep sentences short.** One idea per sentence. Use the active voice and call
  the reader "you".
- **Define terms once per page.** The first time a page uses a Nuphos term,
  explain it in one sentence and link to the Glossary on the
  [Concepts](concepts.mdx) page, for example "A **Bot** is an AI teammate that
  remembers your work."
- **Use the same words everywhere.** Write Bot, Task, Group Chat, Inbox,
  computer, runtime, connector, personal account, Admin, Editor and Viewer. Do
  not write device or workspace, and do not write session when you mean a chat
  or a Task.
- **A computer is a computer.** A laptop, a server and a computer rented from
  Nuphos are all a computer. When where it came from matters, say "a computer
  from Nuphos". Do not write Box, and do not use the cloud provider's name as a
  product name.
- **Leave out internal words.** Do not use terms such as tunnel, ACP, pong,
  instabox, journal, generalAccess or participantIds. Say what the reader sees
  instead, for example "Nuphos can't reach that computer."
- **Quote the interface exactly.** Put buttons, menus and labels in bold,
  spelled as they appear in the English interface, and use an arrow for a path,
  for example **Settings** → **Computers**. Copy the text from the `t('...')`
  call in the source instead of from memory.
- **One action per step.** Write procedures with `<Steps>`, and end each one
  with "You'll know it worked when …".
- **Be honest about limits.** Put a missing feature in a `<Note>` or a "What you
  can't do yet" section, together with what to do instead. Do not hint at future
  plans.
- **Link, don't repeat.** Instead of pasting the same explanation on many pages,
  write one sentence and link to the page that owns it, for example
  `Destructive or high-risk cloud changes wait for your approval. See [Approvals](/use/approvals).`
- **Use site paths for links.** Link to `/use/bots`, not to a relative path or a
  file with the `.mdx` extension.
- **Give every page frontmatter.** Each page needs a `title` and a one-sentence
  `description` of 140 characters or fewer.
- **End with next steps.** Close each page with a "Next steps" `<CardGroup>` of
  two or three cards.
- **Use made-up examples.** Use names such as Acme Studio and addresses such as
  `ada@example.com`.

## Screenshots and images

There are two kinds of images, and they live in different folders.

### Screens of the Nuphos app

Screenshots of the Nuphos app use a light and a dark version saved as:

```text
/images/shots/<id>-light.avif
/images/shots/<id>-dark.avif
```

Show the pair with a `<Frame>`, so readers see the version that matches their
theme:

```mdx
<Frame caption="Pick who can see this Task.">
  <img
    className="block dark:hidden"
    src="/images/shots/task-share-light.avif"
    alt="The Share dialog of a Task, with Can view selected"
  />
  <img
    className="hidden dark:block"
    src="/images/shots/task-share-dark.avif"
    alt="The Share dialog of a Task, with Can view selected"
  />
</Frame>
```

### Other screens

For anything outside the Nuphos app, such as macOS System Settings, a Google
sign-in page, GitHub or the mobile app, take the screenshot yourself:

- Save it as `/images/manual/<id>.png`.
- Add it in the same commit as the page that uses it.
- Hide or replace any real names, email addresses, IDs and other private data
  first.
- Show it with a single image:

```mdx
<Frame>
  <img src="/images/manual/macos-screen-recording-add-app.png" alt="…" />
</Frame>
```

### Before a screenshot exists

When you write a page before its Nuphos app screenshot exists, leave a
placeholder comment where the image will go:

```mdx
{/* shot: members-invite-roles — The Invite member window with the three roles */}
```

Start with `shot:`, then the screenshot ID, then one sentence that describes the
screen. The comment does not appear on the site and `npm run check` ignores it.
The pull request that adds the screenshot replaces the comment with a `<Frame>`.
To list every open placeholder, run this from `apps/docs`:

```sh
grep -rn "shot:" --include=*.mdx .
```

Do not add a `<Frame>` before its image file exists. `npm run check` fails with
`missing local target` when an image path does not resolve.

Always write `src="/images/…"`. Never write `src={"/images/…"}`. The check only
reads the quoted form, so the braced form hides a broken image from it.

Write captions and `alt` text in English. The `alt` text says what is on the
screen.

### Localized pages (`zh-Hant` and `zh-Hans`)

Translated pages live under the matching locale folder at `apps/docs/zh-Hant/`
(Traditional Chinese) and `apps/docs/zh-Hans/` (Simplified Chinese), mirroring
the English folder structure and slug paths:

- List each translated page in its matching `navigation.languages` block inside
  `docs.json`.
- Copy UI labels from `apps/desktop/src/i18n/locales/zh-TW.json` (`zh-Hant`)
  and `apps/desktop/src/i18n/locales/zh-CN.json` (`zh-Hans`) so buttons and
  menu names match the localized app.
- Store localized Nuphos app screenshots under
  `/zh-Hant/images/shots/<id>-{light,dark}.avif` and
  `/zh-Hans/images/shots/<id>-{light,dark}.avif`. Pages without localized
  screenshots yet may temporarily keep `/images/shots/...`.

## Preview your change

Install the Mintlify CLI and run it from `apps/docs`, where `docs.json` lives:

```sh
npm i -g mintlify
mintlify dev
```

If `mintlify dev` does not start, run `mintlify install`. If a page loads as a
404, check that you are running in the folder that contains `docs.json`.

## Validate your change

Use Node.js 22 or later, then run from `apps/docs`:

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` compiles every MDX page, requires `title` and `description`
frontmatter, checks that every page is in the navigation, and resolves local
page and asset links and redirects. It does not verify external URLs, URL
fragments, provider console instructions, or how Mintlify renders the page, so
preview the pages you changed as well. CI runs the same check on every pull
request.

## Add or move a page

1. **Create the page.** Add an `.mdx` file in the folder that matches its
   section, with `title` and `description` frontmatter:

   ```mdx
   ---
   title: "Share a computer"
   description: "Let teammates run their Tasks on your computer."
   ---
   ```

2. **Add it to the navigation.** List the page, without the `.mdx` extension, in
   the right group of `navigation` in `docs.json`. `npm run check` fails for a
   page that is not in the navigation.
3. **Move pages with `git mv`.** When you move or rename a page, add a redirect
   from the old path to the new one in the same pull request. Point every
   redirect straight at the final page, never at another redirect. Delete the
   old file instead of keeping a copy.
4. **Format `docs.json`.** Run Prettier from the root of the repository. CI
   checks the format of `docs.json`. `.mdx` files are not formatted by Prettier.

   ```sh
   npx prettier --write apps/docs/docs.json
   ```

5. **Run the check.** From `apps/docs`, run `npm ci --ignore-scripts` and then
   `npm run check`, as described in
   [Validate your change](#validate-your-change).
6. **Sign off your commits.** Commit with `git commit -s`. See
   [Developer Certificate of Origin](#developer-certificate-of-origin).

## What we look for in a pull request

- **Say what changed and why.** Describe the problem the reader had, not just
  what you edited.
- **Match the product.** Compare what you wrote to the current supported
  release. Take extra care with billing, permission promises, identity scope
  and the list of connections a team can add.
- **Say how you checked it.** Name the pages you previewed and, when you
  describe product behaviour, the version or flow you tried. Say what you did
  not verify. A documentation change with no behaviour to exercise can say so in
  one line.
- **Keep URLs working.** When you move or rename a page, add a redirect in
  `docs.json` or leave a short legacy notice, so existing links keep working.
- **Use the right words.** Call the Nuphos team a team, never a workspace.
  "Workspace" is only for a third-party service's own workspace, such as Slack
  or Notion, and for the local working directory.
- **Keep private data out.** Do not include secrets, tokens, customer details or
  private addresses in text, screenshots or examples. Use obviously fake values.

Pull requests get an automated review in addition to a human one. The automated
review is sometimes wrong. If you think it is, say so and explain why instead of
changing text you believe is correct.

We squash pull requests when merging, so the pull request title and description
become the permanent record. Write them for someone reading the history in a
year. Use an imperative subject under about 72 characters, optionally prefixed
with a scope, for example `docs(connectors): fix the Slack scope list`.

Changes under `apps/docs` that reach the default branch are published to the
site through the Mintlify GitHub App.

## Developer Certificate of Origin

Sign off every commit with `git commit -s`. The documentation follows the same
[Developer Certificate of Origin rules](../../CONTRIBUTING.md#developer-certificate-of-origin)
as the rest of the repository, and CI checks them on every pull request.

## Security

Do not open a public issue or pull request for a security vulnerability. Follow
the [Nuphos security policy](../../SECURITY.md)
and report it through
[GitHub's private vulnerability reporting](https://github.com/nuphos/nuphos/security/advisories/new)
on the `nuphos/nuphos` repository, so a fix can land before the details are
public.

If you notice that a page exposes a real secret or private data, report it the
same way instead of describing it in a public issue.

## Licence

The documentation in this directory is licensed under the
[Creative Commons Attribution 4.0 International licence (CC BY 4.0)](LICENSE).
By submitting a contribution you agree that it is released under the same
licence.

The licence does not grant any rights to the Nuphos name or logo. They are
trademarks, handled as described in the
[trademark policy](../../TRADEMARK.md).
