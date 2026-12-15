# Nuphos Docs

Source for the Nuphos documentation site at [docs.nuphos.ai](https://docs.nuphos.ai),
built with [Mintlify](https://mintlify.com). Configuration lives in `docs.json`;
content lives in the `.mdx` files. Run every command below from `apps/docs`.

## Local preview

Install the Mintlify CLI:

```bash
npm i -g mintlify
```

Run it from `apps/docs` (where `docs.json` lives):

```bash
mintlify dev
```

## Publishing

Changes under `apps/docs` deploy to production when merged to the default branch,
through the Mintlify GitHub App.

## Troubleshooting

- `mintlify dev` not running — run `mintlify install` to re-install dependencies.
- Page loads as a 404 — make sure you are running in the folder containing `docs.json`.

## Validate a change

Use Node.js 22 or later, then run:

```bash
npm ci --ignore-scripts
npm run check
```

The check compiles every MDX page, requires title/description frontmatter,
checks navigation membership, and resolves local page/asset links and redirects.
It does not verify external URLs, URL fragments, provider console instructions,
or the Mintlify visual rendering. Preview changed pages with Mintlify as well.

Before publishing, compare product behavior to the supported release. Review
billing, permission promises, identity scope and new-connection catalog entries
when those features change. Keep historical URLs useful with a legacy notice or
redirect rather than breaking existing links. Do not include secrets or private
customer details in documentation, screenshots or examples.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it
covers previewing a change, `npm run check` and how pull requests are reviewed.
Every commit needs a Developer Certificate of Origin sign-off (`git commit -s`),
as the [repository's contributing guide](../../CONTRIBUTING.md#developer-certificate-of-origin)
explains.

To report a security problem, do not open a public issue. Follow the
[Nuphos security policy](../../SECURITY.md).

## Licence

The content of this directory is licensed under the
[Creative Commons Attribution 4.0 International licence](LICENSE) (CC BY 4.0).
You may share and adapt it, including commercially, as long as you give
appropriate credit, link to the licence and indicate if you made changes.

The Nuphos name and logo are trademarks and are not covered by this licence.
See the [trademark policy](../../TRADEMARK.md).
