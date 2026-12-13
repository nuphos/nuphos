# Contributing to the Nuphos documentation

This directory is the source of the documentation site at
[docs.nuphos.ai](https://docs.nuphos.ai), built with
[Mintlify](https://mintlify.com). Configuration lives in `mint.json`; content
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

## Preview your change

Install the Mintlify CLI and run it from `apps/docs`, where `mint.json` lives:

```sh
npm i -g mintlify
mintlify dev
```

If `mintlify dev` does not start, run `mintlify install`. If a page loads as a
404, check that you are running in the folder that contains `mint.json`.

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
  `mint.json` or leave a short legacy notice, so existing links keep working.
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
