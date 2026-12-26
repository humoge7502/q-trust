# Q-Trust docs-v2 (VitePress)

Next-generation documentation site for [Q-Trust](https://github.com/humoge7502/q-trust) —
VitePress + native Mermaid diagrams + brand theme (cyan/violet on `#0D1117`).
Staged alongside the live mkdocs site; the switchover runbook is in
[MIGRATION.md](./MIGRATION.md). Nothing here affects production until you run it.

## Quick start

```bash
cd docs-v2
npm ci
npm run docs:dev      # dev server at http://localhost:5173/q-trust/
npm run docs:build    # production build → .vitepress/dist
npm run docs:preview  # preview the production build
```

## Layout

```text
docs-v2/
├── package.json               # qtrust-docs (private, vitepress + mermaid)
├── package-lock.json          # lockfile (npm ci / workflow cache key)
├── .vitepress/
│   ├── config.ts              # nav, sidebars, search, head meta, mermaid
│   └── theme/                 # index.ts + custom.css (brand overrides)
├── public/                    # static assets (see note below)
├── index.md                   # home: hero + 6 feature cards + pipeline diagram
├── guide/                     # getting-started.md, installation.md
├── architecture/overview.md   # six subsystems + dataflow diagram
├── security/overview.md       # EIP-712, UUPS+timelock, testing, disclosure
├── packages/                  # sdk.md, inspector.md (real CLI/SDK usage)
├── reference-pages.json       # canonical docs/ reference manifest
├── scripts/prepare-reference.mjs # generates ignored reference/ and public/reference/
├── MIGRATION.md               # mkdocs → VitePress switchover runbook
└── README.md                  # this file
```

## Expected images in `public/`

The site references three brand images, sourced from the design-kit assets and
**now committed** under `docs-v2/public/` (verified present 2026-10-23):

- `public/hero.png` — home-page hero illustration
- `public/logo.png` — site logo (nav/sidebar)
- `public/og-github.png` — social preview image (also referenced by the
  absolute URL in `.vitepress/config.ts`)

## Full reference and compatibility preview

The Reference sidebar is generated on every dev/build invocation from the
canonical Markdown under `../docs/`. Edit those sources and update
`reference-pages.json` when adding a navigation page. Generated files are
ignored by Git; never commit them.

The production MkDocs workflow stays unchanged. See [MIGRATION.md](MIGRATION.md)
for building the candidate at `/q-trust/next/` alongside all legacy URLs and
for the required cutover and rollback gates.
