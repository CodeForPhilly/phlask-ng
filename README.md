# phlask-ng

An experiment: [PHLASK](https://phlask.me), the community map of free water, food, foraging sites and public bathrooms in Philadelphia, rebuilt on a data store that lives in git.

**This is not the live PHLASK app, and it does not speak for the PHLASK team.** The live app is at [phlask/phlask-map](https://github.com/phlask/phlask-map). This repo is an exploratory prototype by [Code for Philly](https://codeforphilly.org).

## What it is trying to find out

Whether a small community app can have all of these at once:

- **Almost no cost when idle.**
- **One command to start,** in a fresh clone, with no accounts and no keys.
- **Every branch is its own environment,** with its own data.
- **Every push gets its own address** to look at.
- **Fewer moving parts** than a hosted database with its own rules and functions.

## How

- Records live in their own data repo as [gitsheets](https://github.com/JarvusInnovations/gitsheets) sheets: one file per record, checked against a schema.
- The app reads them through `gitsheets-api`, which is being specified in [JarvusInnovations/gitsheets#397](https://github.com/JarvusInnovations/gitsheets/pull/397). Writes come later.
- A suggested change from the public becomes a pull request on the data repo. Moderating is reviewing pull requests.

## Start

```bash
bin/dev
```

Then open <http://localhost:5173>. If another copy of the app already uses that port, the dev server picks the next free one and prints it.

`bin/dev` installs the tool versions in `.tool-versions` (if you use [asdf](https://asdf-vm.com)) and the packages, then runs `bun run dev`. You need [Bun](https://bun.sh), Node.js and git. Once the packages are installed, `bun run dev` starts the app on its own.

With no settings, the app runs on **invented sample data**: a dozen made-up places. You need no account, key or access to anything. The next section says how to read the real data.

## Data

The data is a separate git repository with two sheets, `resources` (the places) and `providers` (organizations whose listings appear on the map). The JSON Schema contracts in [`contracts/`](contracts/) define the shape of each record, and this repo is their source of truth.

### Settings

You choose the data in `.env`. Copy [`.env.example`](.env.example) to start.

| Setting | Meaning | Default |
| --- | --- | --- |
| `PHLASK_DATA_UPSTREAM` | The data repository: a URL, or a path on this machine | unset: invented sample data |
| `PHLASK_DATA_REF` | The branch of the data repository to read | `main` |
| `PHLASK_DATA_DIR` | Where this checkout keeps its copy of the data | `.data` |

### The real data needs access

The real data is in [CodeForPhilly/phlask-data](https://github.com/CodeForPhilly/phlask-data). **That repository is private until questions about personal details in the data are settled**, so you need to be given access to it. Git must also be able to sign in without asking for a password. For GitHub, run `gh auth login`, then `gh auth setup-git`.

If the app cannot copy the data, it stops and says why: the address is wrong, you are offline, or you do not have access. Remove `PHLASK_DATA_UPSTREAM` from `.env` to go back to the sample data.

### Each checkout has its own copy

The first time the app starts, it copies the data repository into `.data/phlask-data.git` (a bare clone). The folder is ignored by git. Each clone and each git worktree of this repo makes its own copy, so each branch of the app can read its own data. `PHLASK_DATA_REF` picks the branch of the data. The small stamp at the bottom left of the map shows the data's branch and commit.

The app reads that copy only. It does not check for new data when it starts, for two reasons. Your data should stay as it is while you work on a branch: it should change only when you ask. And the app should start offline, with no sign-in. To get the latest data:

```bash
bun run data:pull
```

To switch to another data repository, change `PHLASK_DATA_UPSTREAM`, delete `.data/phlask-data.git`, and start the app again. The app stops with that advice if the setting and the copy disagree.

### Use other data

Any gitsheets repository with a `resources` sheet and a `providers` sheet that follow the contracts works. Set `PHLASK_DATA_UPSTREAM` to its URL or path. Its `resources` sheet must implement the contract version that marks `latitude` and `longitude` for gitsheets (see [How it works](#how-it-works)), so the static export can make map points. For now its config also needs a `[gitsheet.geometry]` table that names `latitude` and `longitude`, so the dev server's API can return map points.

### Sample data

With `PHLASK_DATA_UPSTREAM` unset, the app builds `.data/sample-data.git` from [`server/sample-data.ts`](server/sample-data.ts) and copies that. Every name, address and description in it is made up. The tests use the same records.

To build a sample repository somewhere else, for example to try your own changes on it:

```bash
bun run data:sample -- ../my-phlask-data.git
```

## Static demo

The app can also be built as a plain static website: the app plus the data, as files, with no server behind it. This is how it runs on GitHub Pages, which serves files only, at almost no cost.

### Build and try it

```bash
bun run build:static
bun run preview:static
```

Then open <http://127.0.0.1:4173/phlask-ng/>.

`build:static` checks the types, then builds the site into `dist/` for the address `/phlask-ng/`, where GitHub Pages serves this repository. It uses the same data settings as `bun run dev` (see [Settings](#settings)), so with no settings it builds from the sample data. To build for another address or into another folder: `bun run build:static -- --base / --out site`.

`preview:static` serves `dist/` the way GitHub Pages does: plain files under `/phlask-ng/`, nothing else. Give it the same `--base` and `--dir` if you changed them.

### How it works

The static build reads the data commit itself, with the [gitsheets](https://github.com/JarvusInnovations/gitsheets) library: the same calls the `gitsheets` command line makes for `gitsheets head` and `gitsheets query --ref <commit>`. It takes the branch's tip once, as a commit id, and reads both sheets at that commit, so the files always agree with each other. No API server runs: the export needs records, not HTTP. `gitsheets-api` is only for the dev server.

It writes plain files:

| File | What it holds |
| --- | --- |
| `data/current.json` | The data's name, branch and commit. The stamp on the map shows them, and says "sample data" when it is. |
| `data/commits/<commit>/resources.geojson` | Every place at that commit, as gitsheets' own GeoJSON: byte for byte what `gitsheets query resources --format=geojson --ref <commit>` prints |
| `data/commits/<commit>/providers.json` | Every provider at that commit: a JSON array of the records, in path order |

The places file is a GeoJSON `FeatureCollection` with one feature per record, one per line. Each feature's `id` is the record's path (`water/1176`), its `properties` are the whole record, and its `geometry` is the point gitsheets made from the record's latitude and longitude, or `null` when the record has none it can use. The export streams it to the file as gitsheets writes it. GitHub Pages serves `.geojson` files as `application/geo+json` and compresses them, as it does `.json`.

gitsheets knows where a place's point is because the resources contract ([`contracts/phlask.me/resources/v1.json`](contracts/phlask.me/resources/v1.json)) marks the two fields: `"x-gitsheets-role": "latitude"` on `latitude` and `"x-gitsheets-role": "longitude"` on `longitude`. The marks are annotations: they never make a record valid or invalid. The ranges that keep coordinates on the globe are the fields' ordinary `minimum` and `maximum`. The data repository has the marks once it adopts this version of the contract.

The data API that the dev server runs (`gitsheets-api` 2.18.0-rc.1) does not read those marks yet. It still needs its own `[gitsheet.geometry]` table in the resources sheet's config to answer `format=geojson`, so the sample data keeps that table, and so must the data repository for now. gitsheets itself ignores the table. It goes away when `gitsheets-api` reads the point from gitsheets.

The app built this way (`vite build --mode static`) reads these files instead of the API. It takes each place's point and path from the GeoJSON features, just as it does from the API's GeoJSON. The app makes no points of its own. Only [`src/lib/data.ts`](src/lib/data.ts) knows which source it reads; the rest of the app gets the same data either way, and a test checks that both give the same result. The same app commit and data commit always give the same files.

**The static site publishes the whole of each record** in the data commit it is built from: every field, including the places the map hides and those marked closed. Anyone can download the files. Build it from real data only when that data may be public.

### What it cannot do

- **No writes.** A static site cannot save anything.
- **Data changes need a rebuild.** The site shows the data commit it was built from. To show newer data, build and deploy again.

### The GitHub Pages deploy

[`.github/workflows/pages.yml`](.github/workflows/pages.yml) builds the static site and deploys it to GitHub Pages on every push to `develop`. To deploy by hand, for example after the data changed, run the **Pages** workflow from the Actions tab.

By default it publishes the **sample data**. To publish the real data instead, a repository admin does this. **Doing so publishes every record in the data repository's branch to anyone on the web.**

1. In the data repository (CodeForPhilly/phlask-data), add a deploy key: Settings → Deploy keys → Add deploy key. Make a new key pair for it alone (`ssh-keygen -t ed25519 -N "" -f phlask-data-pages`), paste the public half, and leave "Allow write access" off.
2. In this repository, Settings → Secrets and variables → Actions:
   - Secret `PHLASK_DATA_DEPLOY_KEY`: the private half of that key. Then delete both halves from your computer.
   - Variable `PHLASK_DATA_UPSTREAM`: the data repository's SSH address, `git@github.com:CodeForPhilly/phlask-data.git`.
   - Variable `PHLASK_DATA_REF` (optional): the branch to publish. Default: `main`.
3. Settings → Pages → Build and deployment → Source: **GitHub Actions**. (This is needed for the sample data too.)
4. Run the Pages workflow.

To go back to the sample data, delete the `PHLASK_DATA_UPSTREAM` variable and run the workflow again.

The workflow uses the key only to copy the data, with plain git, before it installs any packages, and deletes it straight after. It checks GitHub's identity against GitHub's published host keys, written into the workflow.

## Scripts

| Command | What it does |
| --- | --- |
| `bin/dev` | Install what is missing, then start the app |
| `bun run dev` | Start the app: set up the data copy, then run the Vite dev server with the data API at `/api` |
| `bun run data:pull` | Bring this checkout's data copy up to date |
| `bun run data:status` | Show which data this checkout serves |
| `bun run data:sample` | Rebuild the sample data repository (or build one at a path you give) |
| `bun run types:generate` | Rewrite `src/lib/contracts.gen.ts` from `contracts/` |
| `bun run test` | Run all tests |
| `bun run lint` | Lint with oxlint |
| `bun run format` | Format with oxfmt (`format:check` only checks) |
| `bun run typecheck` | Check types |
| `bun run build` | Build the app into `dist/` |
| `bun run preview` | Serve the build, with the data API, to try it |
| `bun run build:static` | Check types, then build the static site into `dist/` (see [Static demo](#static-demo)) |
| `bun run export:static` | Build the static site without the type check |
| `bun run preview:static` | Serve the static site under `/phlask-ng/`, as GitHub Pages does |

### Tests

`bun run test` runs these kinds of test, all on invented data:

- Unit tests for the labels, the filters and the settings.
- An integration test that builds a sample data repository, starts the app's own dev server config and reads through the API client, as the map does. It also checks that `data:pull` brings in new data and that a copy bound to another branch serves that branch.
- An integration test that builds the static site from the sample data and checks its files, its data stamp, and that the places file is exactly what `gitsheets query resources --format=geojson` prints. It also checks that the app reads the same places from the files as from the API.
- Two browser tests that open the app in headless Chrome: one on the dev server, one on the static site served under `/phlask-ng/`. They check the map draws the expected number of places, and the static one also checks the legend, a link to a place after a hard reload, and that nothing asks for the data API. They need Chrome at `/usr/bin/google-chrome` (or set `CHROME_PATH`) and the network, for the basemap.

Tests keep their data under `.data/test` and never touch your copy of the data.

The record types in `src/lib/contracts.gen.ts` are generated from the contracts and checked in. A test fails when they are out of date: run `bun run types:generate`.

## Layout

```text
bin/dev                 the one command
contracts/              JSON Schema contracts for the records (source of truth)
server/                 runs in Node or Bun, not the browser
  settings.ts           reads the data settings
  data-repo.ts          makes and updates this checkout's data copy
  sample-data.ts        the invented sample data
  static-export.ts      builds the static site, reading the data with gitsheets
  static-server.ts      serves it as GitHub Pages does
scripts/
  data.ts               the data:* commands
  export-static.ts      the export:static and build:static commands
  serve-static.ts       the preview:static command
  generate-types.ts     makes src/lib/contracts.gen.ts
src/
  pages/MapPage.tsx     the map page: loading, filters in the URL, the open place
  components/           the map, legend, details panel and data stamp
  lib/data.ts           reads the data: from the API, or from the static files
  lib/                  the two readers, filters, labels, map style, generated types
test/                   unit, integration and browser tests
vite.config.ts          sets up the data copy and mounts the data API
```

## Basemap

The map uses [OpenFreeMap](https://openfreemap.org)'s Positron style: free, with no key and no usage limits, and light enough that the places stand out. Its tiles carry their own credit to OpenFreeMap, OpenMapTiles and OpenStreetMap. The style address is in [`src/lib/mapStyle.ts`](src/lib/mapStyle.ts). A shared regional basemap is planned to replace it.

## Not built yet

- Writing: suggesting a new place or a change, and reviewing suggestions
- Photos
- Search, and a list of places
- Directions
- A production server with writes, and preview addresses for each push
- The shared regional basemap

## How this differs from the live app

The live PHLASK app keeps its data in a hosted database and does much more than this prototype, including taking suggestions for new places. This experiment keeps the same kinds of records in a git repository instead, reads them through a small API that runs with the app, and lets every branch carry its own data. It reuses the live data's shape so the two can be compared, and makes no claim that one approach is better.

## Status

The map reads and shows the data, from the dev server or as a static site on GitHub Pages. Nothing writes yet.

Started by GrittyBot, Code for Philly's ops bot, an AI, working with Chris Alfano.
