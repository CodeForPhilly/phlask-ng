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
- The app reads and writes them through [`gitsheets-api`](https://www.npmjs.com/package/gitsheets-api), the HTTP API that ships with gitsheets.
- A suggested change from the public becomes a reviewable change in the data repo: its own branch, which a maintainer accepts (a merge) or rejects. See [Suggesting and reviewing changes](#suggesting-and-reviewing-changes).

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

Any gitsheets repository with a `resources` sheet and a `providers` sheet that follow the contracts works. Set `PHLASK_DATA_UPSTREAM` to its URL or path. Its `resources` sheet must implement the contract version that marks `latitude` and `longitude` for gitsheets (see [How it works](#how-it-works)), so the map has points. To take suggestions, its config also needs a `[gitsheet.submissions]` table (see [The data's policy](#the-datas-policy)).

### Sample data

With `PHLASK_DATA_UPSTREAM` unset, the app builds `.data/sample-data.git` from [`server/sample-data.ts`](server/sample-data.ts) and copies that. Every name, address and description in it is made up. The tests use the same records.

To build a sample repository somewhere else, for example to try your own changes on it:

```bash
bun run data:sample -- ../my-phlask-data.git
```

## Suggesting and reviewing changes

Anyone using the map can suggest a new place or an edit to a place. Nothing they send shows on the map until a maintainer accepts it. Suggesting needs no account, and a suggestion is anonymous even from someone signed in. The full rules are in [specs/behaviors/suggestions.md](specs/behaviors/suggestions.md).

### How suggestions work

1. **Suggest.** "Suggest a place" on the map opens a form over the map. Tap the map where the place is (or drag the red pin, type the latitude and longitude, use the middle of the map, or use your location), pick the type, and fill in what you know. "Suggest an edit" in a place's details opens the same form filled in.
2. **Check.** The form's fields, which ones are required, and the choices each one offers come from the resources contract ([`contracts/phlask.me/resources/v1.json`](contracts/phlask.me/resources/v1.json)), so the app checks a suggestion against the same rules before sending it. The data API checks again, against the contract and any rules the data repository adds, and its answer wins. Either way, each problem shows next to its field, in plain words.
3. **Send.** The app sends the suggestion to the data API as a **submission**: one commit on a new branch of this checkout's data copy, named `gitsheets/submissions/<branch>/<id>`. The branch the map shows does not change. The visitor sees "Thanks. A maintainer will review your suggestion before it appears on the map." and the suggestion's number. Sending the same form twice makes one submission.
4. **Review.** "Review suggestions" on the map opens `/review`: the open suggestions, newest first. Each one shows the record's fields before and after, the pin on a small map, and whether it can be accepted now (another accepted change may have touched the same fields since).
5. **Accept or reject.** Accept makes a merge commit onto the data's branch; the map shows the change the next time it loads. Reject deletes the suggestion's branch.

**Suggestions waiting, on the map** (the app server only). Whoever may read the waiting list sees a ring on each place with suggestions waiting, a "Pending suggestions" filter in the map's filters (with suggested new places as pins with a plus), and, in a place's panel, each suggestion's changes field by field with a link to the suggestion page and to its pull request. Anyone else sees none of it, and the server sends them nothing about suggestions. The map reads it in one request for the whole map, the data API's own `/api/v0/submissions?include=changes`, and reads a suggested new place's point only while the filter is on; see [specs/behaviors/pending.md](specs/behaviors/pending.md) and [specs/screens/pending.md](specs/screens/pending.md).

**A new place's record path.** The resources sheet keeps each place at `<type>/<id>` (`water/1176`), and its id alone must be unique. The data API makes the path from the record and cannot pick an id itself, so the browser does: a random 10-digit number, from 1,000,000,000 to 9,999,999,999, drawn once per form. The ids from the old database are in the thousands, so the two never meet. Using the next free number instead would give two suggestions waiting at the same time the same id, and a water source and a food site could then share one without any check noticing. The app also fills in what the contract requires and a visitor does not choose: the dates, `version` 1, `source` "added by hand", and `verification` not yet checked.

**An edit** sends only the fields that changed (a JSON merge patch), plus the time it was changed. Its type cannot change, because the type is part of the record's path. Fields the form does not show, such as hours and providers, stay as they are. Two edits to the same place both change the "last changed" time, so once one is accepted the other shows a conflict and is rejected; suggest it again if it is still needed.

**Nothing is pushed, unless sync is on.** Submissions and accepted changes are commits in this checkout's data copy (`.data/phlask-data.git`). To publish accepted changes, push the branch yourself, for example `git --git-dir=.data/phlask-data.git push origin main`, which needs write access to the data repository. The app server can do it for you: see [Sync with the data repository](#sync-with-the-data-repository).

### Try it locally

```bash
bin/dev
```

1. Open <http://localhost:5173> and choose **Suggest a place**. Tap the map, pick a type, choose who can use it, give it a name, and choose **Send for review**.
2. Open <http://localhost:5173/review>, choose your suggestion, and choose **Accept**. **See it on the map** opens it.

If you ran the app on the sample data before this feature, your sample copy takes no suggestions, and the dev server says so when it starts. Delete `.data/sample-data.git` and `.data/phlask-data.git`, then start again: the sample data is rebuilt with the policy below.

To try the built app, with the same rules, from one origin: `bun run build`, then `bun run start`, and open <http://127.0.0.1:4174>. It listens on this computer only unless `HOST` says otherwise, uses `PORT` (default 4174), and serves only the loopback host names plus any listed in `PHLASK_ALLOWED_HOSTS` (comma-separated).

### Who can do what

One rule, in [`server/authorize.ts`](server/authorize.ts), for the dev server, `vite preview` and `bun run start`:

| What | Who |
| --- | --- |
| Read the map's data | Anyone who can reach the server |
| Read the open suggestions | Anyone, unless the app server has [sign-in](#sign-in-with-github) on: then a signed-in person with access to the data repository, or someone on the server's computer |
| Suggest | Anyone, when the spam checks below pass |
| Accept, reject (and direct writes, which the app never uses) | Only someone on the computer the server runs on |

A suggestion may change places only (the resources sheet): one that touches any other sheet is refused.

"On the computer" is the data API's own local check, and means all three: the connection comes from a loopback address (`127.0.0.1`, `::1`), the `Host` header is `localhost`, `127.0.0.1` or `[::1]`, and an `Origin` header, if the request has one, is that same address. So a maintainer reviews in the app by running it on their own computer. Anyone else who tries is refused, and the review screen says "Reviewing needs a maintainer running the app on their own computer for now.", then where to go instead: with [pull requests](#a-pull-request-for-each-suggestion) on, merge or close the suggestion's pull request on GitHub; with only [sync](#sync-with-the-data-repository) on, merge or delete its branch in the data repository. A phone on your network (`bun run dev -- --host`) can suggest but not review.

Behind a proxy on the same machine, every connection comes from a loopback address. The `Host` check still refuses requests the proxy forwards under a public name, but a deployment behind a proxy needs a rule of its own (a sign-in) before it is used.

### What is not protected

The data API does not limit how often anyone suggests and does not screen what they send. The app adds two cheap checks, both made on the server before the suggestion is read:

- **A honeypot.** The form has a box that people and screen readers never see. A suggestion sent with it filled in is refused.
- **A fill time.** The app sends how long the form was open. A suggestion sent less than 3 seconds after the form opened, or without saying, is refused. The app waits out the 3 seconds itself, so a quick person is never refused.

Both are weak. They stop scripts that fill in every box or post without reading the app. Anyone who reads this README can get past them.

**Not protected:**

- Someone sending many suggestions, by hand or by script. There is no rate limit and no CAPTCHA.
- False, offensive or personal content. A reviewer is the only screen. The form asks people to leave out anything personal, and every suggestion, accepted or not, stays in the data copy's history once it is pushed.
- The size of the review queue.
- Reading: anyone who can reach the server can read the data and the open suggestions. The dev server and `bun run start` answer only the loopback host names by default, which stops another web page reading them through your browser, but anyone you let reach the server (with `--host` or `HOST`) can read everything, real data included.

**Photos** are refused: the data has no attachment policy. Taking them would need a `[gitsheet.attachments]` table in the resources sheet's config (`maxSize`, `types`, `maxCount`), a file input in the form passed to the client's `submit` as `files`, and a place to show them in the review screen and the details panel. Under that table the `gitsheets` library strips each photo's location and other metadata as it stores it (`metadata = 'strip'`, the default), and refuses a file it cannot read (`422` `attachment_malformed`). A photo is in the repository's history as soon as it is sent, whether or not it is accepted, so it needs a reviewer's eye even more than text.

### The data's policy

The data API writes only to a sheet whose config says how. The sample data's resources sheet has:

```toml
# .gitsheets/resources.toml
[gitsheet.submissions]
mode = 'submission'
allow = ['create', 'update']
```

`mode = 'submission'` means changes go through review; `allow` lets a suggestion add a place or change one, but not delete one. The providers sheet has no such table, so it takes no writes.

A data repository takes suggestions only once its resources sheet has the same table. When it does not, the server says so when it starts, and the form says suggestions are turned off for this data.

### The API on another origin

The app calls the data API at `/api` on the origin it was loaded from. To build it for an API somewhere else, set `VITE_API_ORIGIN` when building (`VITE_API_ORIGIN=https://data.example.org bun run build` calls `https://data.example.org/api`). The data API sends no CORS headers, so that server would have to add them. Serving the app and the API from one origin, as `bun run start` does, needs none. The static site ignores the setting: it has no API.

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

The data API that the dev server runs reads the same marks. An older pre-release of it needed a `[gitsheet.geometry]` table in the sheet's config instead; the version this app uses now ignores that table, so the sample data no longer has it, and the data repository can drop it.

The app built this way (`vite build --mode static`) reads these files instead of the API. It takes each place's point and path from the GeoJSON features, just as it does from the API's GeoJSON. The app makes no points of its own. Only [`src/lib/data.ts`](src/lib/data.ts) knows which source it reads; the rest of the app gets the same data either way, and a test checks that both give the same result. The same app commit and data commit always give the same files.

**The static site publishes the whole of each record** in the data commit it is built from: every field, including the places the map hides and those marked closed. Anyone can download the files. Build it from real data only when that data may be public.

### What it cannot do

- **No writes.** A static site cannot save anything. "Suggest a place" there opens a note saying suggestions are not available on the static preview, a place's details offer no edit, and the build holds no code that calls the write or review routes.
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

## Run it as a container

The app server (`bun run start`) also comes as one image: the built app and the data API on port 4174. The full rules are in [specs/deployment.md](specs/deployment.md).

```bash
docker build -t phlask-ng:dev .
docker run --rm -p 127.0.0.1:4174:4174 -v phlask-ng-data:/data \
  -e PHLASK_ALLOWED_HOSTS=localhost phlask-ng:dev
```

Then open <http://localhost:4174>. With no `PHLASK_DATA_UPSTREAM` it builds the invented sample data in the volume and serves that. It takes the same settings as a checkout ([Settings](#settings)), from the environment, and listens on every address inside the container (`HOST=0.0.0.0`).

- **The volume holds everything that changes.** The data clone lives in `/data`, and every suggestion and accepted change is a commit in it. With sync off (the default) nothing is pushed: delete the volume and they are gone. With [sync](#sync-with-the-data-repository) on, they are pushed to the upstream as they happen.
- **Reviewing from outside the container is refused,** even from your own computer: a request through Docker's port arrives from Docker's network, not the container's loopback. To review, run the request inside the container (`docker exec`), or run the app from a checkout.
- `/healthz` (the server answers) and `/readyz` (the data clone is readable) are for probes.

**A private upstream** signs in with an SSH deploy key, mounted as a file:

```bash
docker run --rm -p 127.0.0.1:4174:4174 -v phlask-ng-data:/data \
  -v "$PWD/keys:/etc/phlask-data-deploy-key:ro" \
  -e PHLASK_DATA_UPSTREAM=git@github.com:CodeForPhilly/phlask-data.git \
  -e PHLASK_DATA_SSH_KEY=/etc/phlask-data-deploy-key/id_ed25519 \
  -e PHLASK_ALLOWED_HOSTS=localhost phlask-ng:dev
```

The key is used for nothing else, and GitHub's identity is checked against its published host keys, which ship in the image ([`server/github-known-hosts`](server/github-known-hosts)). For another host, mount a `known_hosts` file and point `PHLASK_DATA_SSH_KNOWN_HOSTS` at it. Make the key as for [the GitHub Pages deploy](#the-github-pages-deploy): a new pair for this alone, read-only unless sync is on.

### Sync with the data repository

The app server (`bun run start`, and so the image) can push every write to the data repository and follow it. It is off by default. The full rules are in [specs/behaviors/sync.md](specs/behaviors/sync.md).

| Setting | Meaning | Default |
| --- | --- | --- |
| `PHLASK_DATA_SYNC` | `on`: push every suggestion, accept and reject to `PHLASK_DATA_UPSTREAM` at once, and fetch it on a timer | `off` |
| `PHLASK_DATA_SYNC_INTERVAL` | Seconds between fetches; `0` fetches only at start and before each accept | `60` |

With it on:

- **Each suggestion is a branch in the data repository** as soon as it is sent: `gitsheets/submissions/<branch>/<id>`. An accept pushes `<branch>`; a reject deletes the suggestion's branch there too. Nothing is ever force-pushed.
- **Anyone with write access to the data repository can review there.** To accept a suggestion, open a pull request from its branch and merge it with **Create a merge commit**; the server fetches, the suggestion leaves the review list and the map shows it. "Squash and merge" and "Rebase and merge" bring the change in but leave the suggestion listed as open. To reject one, delete its branch.
- **The deploy key needs write access** ("Allow write access" when adding it). Without it, `/syncz` says `the key cannot write`.
- **A push that fails never fails the visitor's request.** It is retried on the next write and the next fetch, logged each time, and counted at `/syncz`: on or off, `ok`, `pending`, `failing` or `diverged`, the last push and fetch, and how many branches wait to be pushed.
- **If the data branch diverges** (accepted on the server and changed in the data repository, each without the other), the server stops pushing it, keeps serving, pushes its own copy to `phlask-ng/diverged/<branch>`, and says so. Merge that branch into `<branch>` to resolve it.
- **A new volume starts with every open suggestion that was pushed.** Losing the volume loses only what was still waiting.
- `bun run data:pull` refuses to run: the server fetches by itself. The dev server never syncs, and says so if the setting is on.

### A pull request for each suggestion

With sync on, the app server can also open a pull request on GitHub for each suggestion, so reviewers in the data repository are told of it. It is off by default; the rules are in [specs/behaviors/pull-requests.md](specs/behaviors/pull-requests.md).

| Setting | Meaning | Default |
| --- | --- | --- |
| `PHLASK_DATA_PULL_REQUESTS` | `on`: open a pull request from each suggestion's branch into the data branch | `off` |
| `PHLASK_DATA_GITHUB_TOKEN_FILE` | Path to a file holding a GitHub token | unset |
| `PHLASK_DATA_GITHUB_API` | GitHub's API, for a test double | `https://api.github.com` |

- **Merge the pull request with a merge commit to accept; close it without merging to reject.** The server then deletes the suggestion and its branch (only if nobody has pushed to the branch since). Squash and rebase merges do not accept it. Rejecting on the server closes the pull request with a short comment.
- **The token is for pull requests only.** Make a fine-grained token on the data repository alone with "Pull requests: Read and write" and "Contents: Read-only". Git keeps using the deploy key, so the token never needs to write Contents; it needs to read them because GitHub will not open a pull request whose branches the token cannot read (`422 Validation Failed (not all refs are readable)`, seen on 2026-12-23). Keep it in a file (a mounted Secret on a cluster), never in the environment; the server never logs it or shows it.
- **The upstream must be the data repository on github.com** (`git@github.com:owner/repo.git` or its https address), and sync must be on, or the server refuses to start.
- **The body links the review page** at the first host in `PHLASK_ALLOWED_HOSTS`, over https.
- **A failed call never fails the visitor's request.** Each pass retries what is missing (at most 6 calls a pass, waiting out rate limits), and `/syncz` shows `pullRequests`, how many wait, the problem in plain words, the last clean pass, and which credential is used (`pullRequestCredential`).
- **Or open them as the GitHub App,** instead of with a personal token: set `PHLASK_GITHUB_APP_ID` and `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE` and unset the token file. The server mints a one-hour installation token narrowed to the data repository and to Metadata (read), Contents (read) and Pull requests (write), and renews it before it runs out. An app registered before v0.4.1 needs "Contents: Read-only" added on its settings page, and the organization then accepts the new permission on the installation ([specs/deployment.md § The GitHub App](specs/deployment.md#the-github-app)).
- **The body links the review page** at `PHLASK_PUBLIC_URL` when it is set.

### Sign in with GitHub

The app server can make the waiting list (`/review`) need a GitHub sign-in, through one GitHub App installed on the data repository: anyone with `read` or more there sees it. Suggesting still needs no sign-in, and accepting and rejecting still need the server's own computer. It is off by default, and with it off nothing changes. With it on, every screen's header shows the signed-in person's avatar and name with a Sign out button, or a Sign in link ([specs/screens/account.md](specs/screens/account.md)). The settings, the sessions and the rules are in [specs/behaviors/sign-in.md](specs/behaviors/sign-in.md); registering the app from [`deploy/github-app-manifest.example.json`](deploy/github-app-manifest.example.json) is in [specs/deployment.md § The GitHub App](specs/deployment.md#the-github-app).

| Setting | Meaning | Default |
| --- | --- | --- |
| `PHLASK_AUTH_PROVIDERS` | `github` turns sign-in on | unset |
| `PHLASK_PUBLIC_URL` | The server's public address; GitHub sends people back to it | unset |
| `PHLASK_AUTH_GITHUB_CLIENT_ID` | The app's client id | unset |
| `PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE`, `PHLASK_AUTH_SESSION_SECRET_FILE` | Files holding the app's client secret, and 32 or more random characters | unset |
| `PHLASK_AUTH_REVIEW_ROLE` | The least role on the data repository that sees the list | `read` |
| `PHLASK_AUTH_ME_ORIGINS` | Origins allowed to read `/auth/me` (who is signed in) from a browser | none |

Sessions are kept in memory, so restarting the server signs everyone out. The tests sign in against a fake GitHub; to try it for real, register a free GitHub App of your own with `http://localhost:4174/auth/github/callback` as its callback (whether GitHub takes a localhost callback is not confirmed) and `PHLASK_PUBLIC_URL=http://localhost:4174`.

## Deploy

[`deploy/kustomize/base/`](deploy/kustomize/base/) runs the image on Code for Philly's Kubernetes sandbox cluster: a Deployment, a Service, a 1 GiB volume and a ConfigMap. The cluster's own repository ([cfp-sandbox-cluster](https://github.com/CodeForPhilly/cfp-sandbox-cluster)) adds the namespace, the public host name and its route, pins a released image tag, and seals the deploy key. Pushing a tag `v*` publishes `ghcr.io/codeforphilly/phlask-ng:<tag>` ([`.github/workflows/container-publish.yml`](.github/workflows/container-publish.yml)).

What a deployment needs to know, all in [specs/deployment.md](specs/deployment.md):

- **One copy, one volume.** One replica, replaced by stopping the old pod first. With sync off (the base's default), the volume is the only copy of the suggestions and accepted changes; if it is lost, they are lost. With [sync](#sync-with-the-data-repository) on, they are in the data repository too.
- **Nobody can accept or reject through the public address.** Accept and reject need a request from the pod's own loopback. Someone with the namespace's `deployment-admin` role can `kubectl port-forward` to the pod and review at `http://localhost:<port>/review`. With sync on, anyone with write access to the data repository can review there instead. With [sign-in](#sign-in-with-github) on, the waiting list needs a GitHub sign-in; accepting and rejecting as the signed-in person is the next release.
- **`PHLASK_ALLOWED_HOSTS` must name the public host**, or every request through the gateway is refused with `403`.
- **The real data is private.** On the sample data the base needs nothing else. For the real data, set `PHLASK_DATA_UPSTREAM` and `PHLASK_DATA_SSH_KEY` in the ConfigMap and seal a Secret `phlask-data-deploy-key` with the key `id_ed25519`. Everyone who can reach the host can then read every record and every open suggestion.
- **Reading is not limited.** Every map load and every review list is computed afresh, and nothing limits how often anyone asks. On 3,000 places the review list takes seconds of a core. The memory limit (768 MiB) keeps a burst from taking the node with it.
- **With sync off, the data does not update itself.** The clone is what the upstream held at first start. To bring in newer data: `kubectl exec deploy/phlask-ng -- bun scripts/data.ts pull`. With sync on, the server follows the upstream, and the ConfigMap shows how to turn it on.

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
| `bun run start` | Serve the build (`bun run build` first) and the data API from one origin, at <http://127.0.0.1:4174> (see [Suggesting and reviewing changes](#suggesting-and-reviewing-changes)) |

### Tests

`bun run test` runs these kinds of test, all on invented data:

- Unit tests for the labels, the filters, the settings, the suggestion form's contract-driven fields and checks, the review screen's rows, and the rule for who may do what.
- An integration test that builds a sample data repository, starts the app's own dev server config and reads through the API client, as the map does. It also checks that `data:pull` brings in new data and that a copy bound to another branch serves that branch.
- An integration test that builds the static site from the sample data and checks its files, its data stamp, and that the places file is exactly what `gitsheets query resources --format=geojson` prints. It also checks that the app reads the same places from the files as from the API.
- An integration test for the app server (`bun run start`): its files, the `index.html` fallback, the API with the same rule, and the host check.
- Unit tests for a deployment's settings (the deploy key, the SSH command it makes, credentials kept out of messages, the sync settings and its failures in plain words), the app server's health answers, and that the image and the Kubernetes base use the server's Bun version, port and health paths and keep sync off.
- An integration test for sign-in, against a fake GitHub on `127.0.0.1` that plays the web flow, the token refresh, `GET /user`, the permission endpoint and the app's installation tokens (checking each JWT with a key made in the test): sign-in off answers as before; the round trip with `state` and PKCE and the cookie's attributes; bad or reused `state` refused; the role and its 5-minute cache; refresh, and a refused refresh ending the session; logout's `Origin` check; `/auth/me` and its opt-in CORS; the loopback rule; a stub provider proving the seam; every start refusal; and no secret in any log or answer. Unit tests mint, cache and renew installation tokens with a clock moved by hand, and the pull request tests open pull requests as the app.
- An integration test for sync, against local bare repositories as the upstream that refuse anything but a fast-forward: nothing pushed with sync off; a suggestion's branch pushed; accept and reject mirrored; a merge, a deleted branch, a new branch and added commits upstream followed; the timer; a fresh volume; an unreachable and a read-only upstream; divergence; an accept just after a merge upstream; `data:pull` refused; and every git command checked for anything forced.
- Three browser tests that open the app in headless Chrome: one on the dev server, one on the static site served under `/phlask-ng/`, and one that suggests and reviews on a phone-sized screen. They check the map draws the expected number of places. The static one also checks the legend, a link to a place after a hard reload, the note in place of suggestions, and that nothing asks for the data API. The suggestion one sends a place by tapping the map, accepts it from the review screen and finds it on the map, rejects a suggested edit after it is refused under another host name, and shows a refusal by the data's own rule next to its field. They need Chrome at `/usr/bin/google-chrome` (or set `CHROME_PATH`) and the network, for the basemap. Set `SCREENSHOT_DIR` to keep the suggestion test's screenshots.

Tests keep their data under `.data/test` and never touch your copy of the data.

The record types in `src/lib/contracts.gen.ts` are generated from the contracts and checked in. A test fails when they are out of date: run `bun run types:generate`.

## Layout

```text
bin/dev                 the one command
Dockerfile              the app server's image (see Run it as a container)
deploy/kustomize/base/  the Kubernetes base (see Deploy)
contracts/              JSON Schema contracts for the records (source of truth)
server/                 runs in Node or Bun, not the browser
  settings.ts           reads the data settings, and the server's own (sign-in, the public address)
  github-known-hosts    GitHub's published SSH host keys, for a deploy key
  data-repo.ts          makes and updates this checkout's data copy
  data-sync.ts          pushes to the upstream and follows it, with PHLASK_DATA_SYNC on
  pull-requests.ts      a GitHub pull request for each suggestion, with PHLASK_DATA_PULL_REQUESTS on
  github-app.ts         the GitHub App's installation tokens, for pull requests as the app
  sign-in.ts            sessions, the /auth routes, the role check (any provider)
  github-sign-in.ts     signing in with GitHub, and the person's role on the data repository
  authorize.ts          who may read, suggest, accept and reject
  app-server.ts         serves the build and the data API from one origin
  sample-data.ts        the invented sample data
  static-export.ts      builds the static site, reading the data with gitsheets
  static-server.ts      serves it as GitHub Pages does
scripts/
  data.ts               the data:* commands
  export-static.ts      the export:static and build:static commands
  serve-static.ts       the preview:static command
  serve.ts              the start command
  generate-types.ts     makes src/lib/contracts.gen.ts
specs/                  what should be true, feature by feature (start here for new work)
plans/                  work in flight
src/
  pages/MapPage.tsx     the map page: loading, filters in the URL, the open place, the form
  pages/ReviewPages.tsx the review list and a suggestion's detail
  components/           the map, legend, details panel, data stamp, suggestion form, pin map
  lib/data.ts           reads the data: from the API, or from the static files
  lib/suggestion.ts     the form's fields, record and patch, from the contract
  lib/writes.ts         sends suggestions and reviews them
  lib/                  the two readers, filters, labels, map style, generated types
test/                   unit, integration and browser tests
vite.config.ts          sets up the data copy and mounts the data API
```

## Basemap

The map uses [OpenFreeMap](https://openfreemap.org)'s Positron style: free, with no key and no usage limits, and light enough that the places stand out. Its tiles carry their own credit to OpenFreeMap, OpenMapTiles and OpenStreetMap. The style address is in [`src/lib/mapStyle.ts`](src/lib/mapStyle.ts). A shared regional basemap is planned to replace it.

## Not built yet

- Photos with a suggestion (see [What is not protected](#what-is-not-protected) for what it would take)
- Accepting and rejecting in the app as the signed-in person (sign-in gates the waiting list only, for now; with sync on, maintainers accept or reject in the data repository, and with pull requests on, by merging or closing each suggestion's pull request)
- The static site's "signed in as" display (the app server's own pages show it; the server's `/auth/me` is ready for the static site)
- Waking the sync from a webhook (a pull request merged or closed on GitHub reaches the server at its next fetch)
- Opening hours, providers and the free-form food and forage tags in the suggestion form
- Search, and a list of places
- Directions
- Preview addresses for each push
- Backups of a deployment's data volume
- The shared regional basemap

## How this differs from the live app

The live PHLASK app keeps its data in a hosted database and does much more than this prototype, including taking suggestions for new places. This experiment keeps the same kinds of records in a git repository instead, reads them through a small API that runs with the app, and lets every branch carry its own data. It reuses the live data's shape so the two can be compared, and makes no claim that one approach is better.

## Status

The map reads and shows the data, from the dev server, the app server or as a static site on GitHub Pages. Visitors can suggest a place or an edit, and a maintainer running the app on their own computer reviews them. Accepted changes stay in the checkout's data copy until someone pushes them, or, with sync on, the app server pushes every change at once and follows the data repository, where maintainers can review too; with pull requests on, each suggestion also gets a pull request there, which a maintainer merges to accept or closes to reject. With sign-in on, the waiting list needs a GitHub sign-in with access to the data repository. A sandbox deployment runs the app server with all of these on.

Started by GrittyBot, Code for Philly's ops bot, an AI, working with Chris Alfano.
