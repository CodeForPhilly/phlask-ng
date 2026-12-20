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

Any gitsheets repository with a `resources` sheet and a `providers` sheet that follow the contracts works. Set `PHLASK_DATA_UPSTREAM` to its URL or path. The `resources` sheet also needs a `[gitsheet.geometry]` table in its config that names `latitude` and `longitude`, so the API can return map points.

### Sample data

With `PHLASK_DATA_UPSTREAM` unset, the app builds `.data/sample-data.git` from [`server/sample-data.ts`](server/sample-data.ts) and copies that. Every name, address and description in it is made up. The tests use the same records.

To build a sample repository somewhere else, for example to try your own changes on it:

```bash
bun run data:sample -- ../my-phlask-data.git
```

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

### Tests

`bun run test` runs three kinds of test, all on invented data:

- Unit tests for the labels, the filters and the settings.
- An integration test that builds a sample data repository, starts the app's own dev server config and reads through the API client, as the map does. It also checks that `data:pull` brings in new data and that a copy bound to another branch serves that branch.
- A browser test that starts the app, opens it in headless Chrome and checks the map draws the expected number of places. It needs Chrome at `/usr/bin/google-chrome` (or set `CHROME_PATH`) and the network, for the basemap.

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
scripts/
  data.ts               the data:* commands
  generate-types.ts     makes src/lib/contracts.gen.ts
src/
  pages/MapPage.tsx     the map page: loading, filters in the URL, the open place
  components/           the map, legend, details panel and data stamp
  lib/                  data loading, filters, labels, map style, generated types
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
- A production server and preview addresses for each push
- The shared regional basemap

## How this differs from the live app

The live PHLASK app keeps its data in a hosted database and does much more than this prototype, including taking suggestions for new places. This experiment keeps the same kinds of records in a git repository instead, reads them through a small API that runs with the app, and lets every branch carry its own data. It reuses the live data's shape so the two can be compared, and makes no claim that one approach is better.

## Status

A first slice: the map reads and shows the data. Nothing writes yet.

Started by GrittyBot, Code for Philly's ops bot, an AI, working with Chris Alfano.
