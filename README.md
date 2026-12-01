# FieldLog

Offline-first inspection photo documentation PWA (iPhone, iPad, Android, desktop).
The working name lives in `src/config/app.ts`. Change it there before launch.

**Data persistence is the #1 requirement.** Start with `docs/ARCHITECTURE.md`.

## Quick start

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # 37 persistence / backup / recovery / migration tests
npm run build        # typecheck + production build to dist/
npm run preview      # serve dist/ (service worker active) on :4173
```

Python validator (stdlib only; uses `jsonschema` too if it is installed):

```bash
npm run make-fixture                       # writes tests/out/sample.photolog
python tools/validate_photolog.py tests/out/sample.photolog
python tools/validate_photolog.py --json --extract out/ backup.photolog
```

## Deployment

**Live (GitHub Pages):** https://rogerse11.github.io/Snapify/

Every push to `main` runs `.github/workflows/deploy.yml`, which typechecks, runs all tests, checks
the Python validator against an app-generated package, builds with `BASE_PATH=/Snapify/`, and deploys.
If any test fails, nothing is deployed. Pull requests run the same checks without deploying.

> ⚠️ **Pick the final URL before field use.** Each phone stores data separately for each web
> address, so moving from `rogerse11.github.io/Snapify/` to another address later (Cloudflare, a
> custom domain) means every inspector must back up and restore. A custom domain lets you change
> hosts later without moving anyone's data. To use one: set `BASE_PATH: /` in the workflow and add
> `public/CNAME` containing the domain.

Install on iPhone: open the URL in **Safari** → Share → **Add to Home Screen**. Open it once
online, wait for "Ready to work offline", and it then works in airplane mode.

### How the GitHub Pages build differs

- `BASE_PATH` sets the subfolder (`/Snapify/`) for Vite, the router, the app manifest and the offline worker.
- GitHub Pages has no rewrites, so the build copies `index.html` to `404.html`. Opening a link
  straight to a project or photo still loads the app (the host returns HTTP 404 with the app
  inside, and once installed the offline worker answers instead).
- `public/.nojekyll` makes GitHub serve the files as-is.
- `public/_headers` and `_redirects` are ignored by GitHub. They are kept for Cloudflare Pages.

### Alternative: Cloudflare Pages

Connect the repo, build command `npm run build` (no `BASE_PATH`), output `dist`, `NODE_VERSION=22`.

### Local GitHub Pages check

```bash
BASE_PATH=/Snapify/ npm run build
node e2e/gh-pages-server.mjs 4174 /Snapify/      # mimics GitHub Pages (no rewrites, 404.html)
# optional end-to-end: npm i -D playwright && npx playwright install chromium
BASE_URL=http://localhost:4174/Snapify node e2e/smoke.mjs
```

## Layout

```
src/config/app.ts            name, colours, format ids (central branding)
src/db/                      Dexie schema (versioned) + record types
src/services/                all persistence logic (no React)
  projects.ts photos.ts annotations.ts settings.ts operations.ts
  recovery.ts                startup integrity check, orphan recovery, deep hash check
  storageHealth.ts           quota / persistence / preflight
  reminders.ts               backup reminder rules (pure)
  backup/                    manifest (Zod) · exporter · validate · restore · status (handoff/verify)
src/state/                   Zustand: transient UI state only (save status, toasts)
src/hooks/useAutosave.ts     debounced text autosave
src/lib/                     image (canvas), gps, deliver (share/download/save picker), hash, logger
src/pages/ src/components/   UI
tests/                       Vitest + fake-indexeddb
tools/validate_photolog.py   package validator for the Windows side
docs/                        architecture, format spec, JSON Schema, test checklist
```

## Status

| Phase | State |
|---|---|
| 1 Foundation (PWA, schema, storage, tests) | Done |
| 2 Projects, capture/import, gallery, descriptions, autosave | Done |
| 3 GPS, inspection areas, ordering | Done |
| 3 Annotation **editor UI**, custom-field **template editor UI** | **Not started.** Data model, storage, export, restore and the renderer exist; there is no UI to create shapes or templates yet. |
| 4 `.photolog` spec, export, restore, Backup Center, verification, Python validator | Done |
| 5 Automated tests, Chrome smoke test, build | Done |
| 5 Physical iPhone/iPad testing | **Not done.** See `docs/TESTING.md` |
