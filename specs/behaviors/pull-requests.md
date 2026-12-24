# Behavior: A pull request for each suggestion

## Rule

With `PHLASK_DATA_PULL_REQUESTS=on`, on top of sync ([sync.md](sync.md)), the app server opens a pull request on GitHub for each suggestion's branch, from that branch into the data branch, so the people who review in the data repository are told of it and review it there. Merging the pull request with a merge commit accepts the suggestion, as merging its branch always has. Closing it without merging rejects it: the server deletes the suggestion, and its branch on the upstream. Rejecting on the server closes the pull request.

It is off by default. With it off, the server makes no call to GitHub's API and behaves exactly as v0.2.0 did.

Git still goes over SSH with the deploy key, as in v0.2.0. A token is used for GitHub's pull requests API alone, and never by git: either a personal token from a file, or, when the GitHub App is configured, an installation token the app mints ([The token, or the app](#the-token-or-the-app)). A call that fails never fails a visitor's request, and is retried and shown.

## Applies To

- The app server (`bun run start`, and so the image and the Kubernetes base): [`server/pull-requests.ts`](../../server/pull-requests.ts), driven by the sync's passes in [`server/data-sync.ts`](../../server/data-sync.ts), started by [`scripts/serve.ts`](../../scripts/serve.ts).
- The settings, [`server/settings.ts`](../../server/settings.ts).
- `/syncz` ([sync.md § Status](sync.md#status-syncz)) and the review detail ([screens/review.md](../screens/review.md)).
- Not the dev server or `vite preview`, which never sync. Not the static site.

## Details

### Settings

| Setting | Values | Default |
| --- | --- | --- |
| `PHLASK_DATA_PULL_REQUESTS` | `off` or `on` | `off` |
| `PHLASK_DATA_GITHUB_TOKEN_FILE` | Path to a file holding a GitHub token, and nothing else (surrounding white space is ignored) | unset |
| `PHLASK_DATA_GITHUB_API` | GitHub's REST API base URL | `https://api.github.com` |
| `PHLASK_GITHUB_APP_ID` | The GitHub App's id: open pull requests as the app ([sign-in.md](sign-in.md#settings)) | unset |
| `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE` | Path to the app's private key (PEM) | unset |

The server refuses to start, with a message naming the setting, when:

- `PHLASK_DATA_PULL_REQUESTS=on` without `PHLASK_DATA_SYNC=on`: the pull request's branch would never reach GitHub.
- `PHLASK_DATA_PULL_REQUESTS=on` with neither `PHLASK_DATA_GITHUB_TOKEN_FILE` nor the GitHub App (`PHLASK_GITHUB_APP_ID` and `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE`), or with both: the server uses one credential and will not guess which.
- Only one of the app's two settings is set, the app id is not a number, or either is set while pull requests are off.
- `PHLASK_DATA_PULL_REQUESTS=on` and `PHLASK_DATA_UPSTREAM` is not a repository on github.com the server can name as `owner/repo`: `git@github.com:owner/repo.git`, `ssh://git@github.com/owner/repo.git` or `https://github.com/owner/repo.git` (`.git` optional).
- `PHLASK_DATA_GITHUB_TOKEN_FILE` is set while pull requests are off, or `PHLASK_DATA_GITHUB_API` while neither pull requests nor GitHub sign-in is on, so it would not be used (as `PHLASK_DATA_SSH_KEY` is refused without an SSH upstream).
- `PHLASK_DATA_GITHUB_API` is not an `https://` URL (`http://` is taken for a loopback host only, for tests), or carries a user name, a password, a query or a fragment.
- The token file or the private key cannot be read, or is empty, or the key is not a PEM private key, when the server starts. The message names the setting and the path, never the file's contents.

**The token is a file**, like the deploy key: on a cluster, a Secret mounted as a file. It is never in a ConfigMap, the process environment, a URL, a command line or the repository's config. The server reads the file before each pass that calls GitHub, so a rotated Secret is picked up without a restart.

**The token is never shown.** It goes in the `Authorization` header of requests to the API's origin only; a redirect is not followed. Any text the server logs or keeps from a call (GitHub's message, a network error) has the token's value, and anything shaped like a GitHub token (`ghp_…`, `github_pat_…` and the like), replaced by `[redacted]` first. `/syncz` holds only the fixed phrases below.

**The review link.** `PHLASK_PUBLIC_URL` when it is set: `<PHLASK_PUBLIC_URL>/review/<id>`. Otherwise, as in v0.3.0, the first name in `PHLASK_ALLOWED_HOSTS`, over `https://`: `https://<host>/review/<id>`. With neither, the body has no link.

### The token, or the app

The server uses exactly one credential for the pull requests API, and `/syncz` names its kind (`pullRequestCredential`: `token-file` or `github-app`), never its value.

- **A token file** (`PHLASK_DATA_GITHUB_TOKEN_FILE`), as in v0.3.0: read before each pass.
- **The GitHub App** (`PHLASK_GITHUB_APP_ID`, `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE`), the same app people sign in through ([sign-in.md](sign-in.md)). Before a pass the server makes sure it holds an installation token that is good for 5 more minutes; otherwise it mints one:
  1. A JSON web token, RS256, signed with the private key: `iat` 60 seconds ago, `exp` 9 minutes ahead, `iss` the app id. Made afresh for each mint, never kept.
  2. Once, then whenever a mint answers `404`: `GET <API>/repos/<owner>/<repo>/installation` with it, for the installation's id.
  3. `POST <API>/app/installations/<id>/access_tokens` with it, narrowed to the data repository and to exactly the permissions the calls need ([below](#the-tokens-permissions)): `{"repositories": ["<repo>"], "permissions": {"metadata": "read", "contents": "read", "pull_requests": "write"}}`. The answer's `token` and `expires_at` (one hour) are kept in memory; with no readable `expires_at`, an hour is assumed.
  Calls made at once share one mint. A mint that fails makes the pass's problem `the app could not get an installation token`, with GitHub's message logged (redacted), and is tried again at the next pass. A mint GitHub refuses with `422` (the installation does not grant a permission the server asks for: an app registered before Contents was added, whose new permission the organization has not accepted yet) makes it `the app is not granted the permissions it asks for (accept them on the installation)`.
- **Both, or the app half-set:** the server does not start.

The pull request calls themselves are the same whichever credential is used. With the app, GitHub shows the app's bot account as opening, commenting on and closing the pull requests.

### The token's permissions

A fine-grained personal access token on the data repository alone, or the GitHub App installed on it alone, with:

| Permission | Why |
| --- | --- |
| Pull requests: Read and write | List, open and close pull requests, and comment on one (a pull request's comments are issue comments; GitHub takes "Pull requests: write" for them) |
| Contents: Read-only | Opening a pull request: GitHub must find both its branches readable by the token |
| Metadata: Read-only | GitHub adds it to every fine-grained token |

**Contents: Read-only is needed.** Found on the sandbox on 2026-12-23: with only Metadata (read) and Pull requests (write), `POST /repos/{owner}/{repo}/pulls` with an installation token was refused with `422 Validation Failed (not all refs are readable)`. GitHub checks that the token can read the head and base branches before it opens the pull request. v0.4.0's specs said Contents was not needed; that was wrong. Read is enough: the token still never pushes. The server pushes and deletes branches over SSH with the deploy key, never with the token, so the token cannot change the data.

**An app or token made before this:** for an app already registered, its owner adds "Contents: Read-only" on the app's settings page (Permissions & events), and the organization then accepts the new permission on the installation (GitHub asks an owner to review and accept it; until then the installation keeps its old permissions). For a fine-grained token, edit it to add "Contents: Read-only" on the data repository.

### The calls

Every call is to `<PHLASK_DATA_GITHUB_API>/repos/<owner>/<repo>/…`, with `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, and a 20-second limit.

| Call | When |
| --- | --- |
| `GET pulls?state=open&base=<branch>&per_page=100` | Once in each pass that calls GitHub: the open pull requests into the data branch, read for the ones whose head is a suggestion's branch in this repository |
| `GET pulls?state=all&head=<owner>:gitsheets/submissions/<branch>/<id>&per_page=100` | For an open suggestion with no open pull request, before opening one: never a second for the same head |
| `POST pulls` | To open one: `title`, `body`, `head` (the suggestion's branch), `base` (the data branch), `maintainer_can_modify: false` |
| `POST issues/<number>/comments` | After a reject on the server, once |
| `PATCH pulls/<number>` with `state: closed` | After a reject on the server |

The server never calls the merge API. A pass makes at most 6 calls; what is left waits for the next pass.

### The pull request

The title and the body say what is suggested. The server reads it from the suggestion itself, in its own clone: the records the suggestion's branch changes, each before and after, as the review detail shows them. It reads them with a reader of its own, so it does not depend on the data API being mounted yet.

**Why (v0.4.2).** Until v0.4.1 the title was the submission's subject (the commit's first line, written by the browser that sent it), read through the data API's backend. The server's first pass runs at start, before the data API is mounted, and that pass had no backend to read with: every pull request opened by a start pass was titled `Submission <id>`, with nothing about what it held. A suggestion gets its pull request at a start pass whenever the pass after its push did not open one (GitHub refused, as on 2026-12-23 before the app had Contents: read; or the server restarted), so a suggestion still waiting for its pull request when the server restarted got the bare id. A pull request opened by the pass right after a suggestion was sent had the subject (`Suggest an edit to Sugarhouse (bathroom/5248627662)`): the same code, with the backend in place.

#### The title

From the first record the suggestion changes on the resources sheet (a suggestion from the map changes exactly one). Its **name** is the record's `name` after the change, else before it; its **address** the same with `address`; its **path** is `<type>/<id>` (`bathroom/5248627662`); its **noun** the place's type in words, in lower case (`water source`, `food site`, `foraging site`, `bathroom`; `place` for a type the app does not know).

| The suggestion | Title |
| --- | --- |
| An edit, with a name | `Suggest an edit to <name> (<path>)` |
| An edit, no name, an address | `Suggest an edit to <address> (<path>)` |
| An edit, neither | `Suggest an edit to <path>` |
| A new place, with a name | `Suggest a new <noun>: <name>` |
| A new place, no name, an address | `Suggest a new <noun> at <address>` |
| A new place, neither | `Suggest a new <noun> (<path>)` |
| Removing a place (the data's policy refuses it; shown if it ever comes) | `Suggest removing <name> (<path>)`, or `Suggest removing <path>` |

More than one record: `, and <n> more` is added (`Suggest a new bathroom: Example Hall, and 1 more`).

- **The name and the address are a stranger's words.** Each has control characters and line breaks turned to spaces, its white space run together, and is cut to 60 characters (`…` at the end when cut). The whole title is then made inert as the data API's own GitHub mirror does (`gitsheets-api`, `github/text.js`): `@` mentions, `#` references, `<` and `>`, and `://` are replaced by look-alike characters GitHub does not act on, and the title is cut to 100 characters.
- **When the content cannot be read** (the branch is gone from the clone, or holds no record of a sheet): the submission's subject, made inert and cut the same way, as before v0.4.2; `Submission <id>` only when that is empty too. Never the bare id when the suggestion's records can be read.

#### The body

Made by the server:

````
A suggestion sent through the map and taken by the phlask-ng server, submission `<id>`.

What it changes, as the visitor wrote it:

```text
A change to bathroom/5248627662
Name: Sugarhouse -> Sugarhouse Cafe
Who can use it: Open to everyone -> Customers only
```

Review it on the map: https://<host>/review/<id>

Merge with a merge commit to accept. Close without merging to reject.

Squash and rebase merges do not accept it: the suggestion stays open.
````

- **The summary,** for each record the suggestion changes, in the words of the review detail ([screens/review.md § The detail](../screens/review.md#the-detail)):
  - **A change:** `A change to <path>`, then each field that differs, `<label>: <before> -> <after>`, `none` for a field with no value.
  - **A new place:** `A new <noun> at <path>`, then `Type: <type>`, `Name: <name>` and `Address: <address, with city, state and ZIP>`, `none` for one it lacks.
  - **Removing a place:** `Removes <path>`.
  - Only the fields a visitor gives, which the map shows to anyone; the fields the app sets (id, dates, version, source, verification) are left out. At most 20 field lines in all, then `and <n> more fields`; each value on one line (control characters and line breaks to spaces) and cut to 200 characters.
- **Stranger's words are code, never markdown.** The summary is a fenced code block (`text`), whose fence is a run of backticks longer than any in the summary (at least three), so nothing in it can close the block. GitHub renders nothing inside a code block: no mention, no `#` reference, no link, no HTML, no image. This was chosen over escaping markdown, which has to know every construct GitHub turns into a link or a notice (autolinked URLs, `@` and `#`, emoji, HTML) and fails open when it misses one; a code block fails closed.
- The review line is there only when the review link is known. When the content cannot be read, the summary is left out and the rest stays.

**No personal data.** A submission holds its records, its subject, when it was sent, and its actor: always `Anonymous` for a suggestion from the map, a signed-in person's included ([sign-in.md](sign-in.md)). The title and body hold the records' fields only. Never when it was sent, the actor, the commit's author, the subject (when the records can be read), or anything about the request. A record's fields are what a visitor typed for the map to show; a visitor who types their own details into a place's description has them in the pull request as in the review.

#### Written once

The title and the body are written when the pull request is opened, and never edited after. A pull request open already keeps its own: the server makes no call to change a title, so the ones v0.4.1 opened as `Submission <id>` keep it until a person edits the title on GitHub or the pull request is closed. This spec never kept titles in step with the suggestion, and doing so would cost a call per pull request per pass (a pass makes at most six) and overwrite a title a reviewer edited by hand.

### Opening: every open suggestion on the upstream gets one

After each pass's pushes, the server looks at every open suggestion (its branch is in the clone and its head is not in the data branch's history) whose branch is on the upstream where the clone has it:

| GitHub has, for its branch | The server |
| --- | --- |
| An open pull request into the data branch | Nothing; it remembers the pull request's number and address |
| No open one; a merged one whose head is the suggestion's head | Nothing: squashed or rebased on GitHub, which is not an accept ([sync.md § Accepting in the data repository](sync.md#accepting-in-the-data-repository)). It does not ask again while the head stays the same |
| No open one; a closed one, not merged, whose head is the suggestion's head | Rejects it (below) |
| None, or only ones whose head is older (commits were added after they closed) | Opens one. If GitHub answers `422` because one exists already (an open that landed whose answer was lost), it reads it back by head instead |

So a failed call, a restart, and a new volume all heal at the next pass: nothing is kept on disk, and nothing is opened twice.

### Closing on GitHub rejects

A pull request from a suggestion's branch closed without merging is a reject. The server:

1. Deletes the suggestion's local branch, only if it is still at the head the closed pull request had: the data API's own reject (`update-ref -d` with the old value).
2. Deletes the branch on the upstream, with the lease v0.2.0 puts on every delete (`--force-with-lease=<ref>:<commit last seen>`, [sync.md § Pushing](sync.md#pushing-every-write-at-once)). If someone has pushed to it since, the delete is refused, the next fetch copies the branch in again, and it is back for review with a new pull request.

**Why the server deletes the branch, rather than wait for a person to.** Closing a pull request does not delete its branch unless the person also clicks "Delete branch". If the branch stayed, the suggestion would stay half-rejected: gone from the clone that saw the close, but copied in again by any new volume (which sees an upstream branch it never saw), whose server would then have to read the closed pull request again to reject it once more. Deleting it keeps v0.2.0's one rule, "a suggestion's branch deleted upstream is rejected", the truth on both sides, and leaves no dead branches. The lease makes it safe: only the commit the closed pull request showed is deleted. GitHub's "Restore branch" on the closed pull request undoes it; to take a rejection back, restore the branch and reopen the pull request (a branch restored with its pull request still closed is rejected again).

### Rejecting on the server closes the pull request

After a reject on the server (a request from the server's own machine), the reject's delete is pushed as in v0.2.0, and the server then comments on the suggestion's pull request, once:

> Rejected in the phlask-ng review on the server. The suggestion's branch is deleted.

and closes it (`PATCH … state: closed`; a `422` because it is closed already is fine). The reviewer's reason is not posted: the data API's local backend does not keep it either, and it may hold more than the pull request needs.

GitHub closes a pull request by itself when its head branch is deleted, so the pull request closes even if the server restarts before it comments; only the comment is lost then. The close waits in memory, and is retried each pass until done.

### Accepting

Unchanged from v0.2.0: a merge commit of the suggestion's branch on the data branch is the accept.

- **Merged on GitHub with "Create a merge commit":** at the next fetch the server fast-forwards and reads the suggestion as accepted. The pull request is merged already; nothing more to do.
- **Accepted on the server:** the data branch is pushed, and GitHub marks the pull request merged when its head reaches the base. If the data repository allows changes to its data branch only through a pull request (a ruleset), that push is refused (`the key cannot write`) and the branch diverges ([sync.md § When the branch diverges](sync.md#when-the-branch-diverges)): with such a ruleset, accept on GitHub.

### Failures

A call that fails leaves the suggestion taken and pushed, and the visitor's answer as it was. It is logged with GitHub's message, redacted, and retried at the next pass.

| What went wrong | `pullRequestProblem` |
| --- | --- |
| `401` | `the token was refused` |
| `403` that is not a rate limit, or `404` (a fine-grained token without the repository, or without "Pull requests: write") | `the token cannot open pull requests` |
| `403` or `429` with `Retry-After`, or with `X-RateLimit-Remaining: 0` and `X-RateLimit-Reset`, or saying "rate limit" | `rate limited until <time>` (ISO 8601, UTC) |
| No answer (DNS, refused, timeout), or a `5xx` | `GitHub could not be reached` |
| `422` when opening, GitHub's message saying `not all refs are readable` | With the app: `the app cannot read the branches (grant it Contents: read)`. With the token file: `the token cannot read the branches (grant it Contents: read)` |
| `422` when opening, otherwise, with no open pull request to read back | `GitHub refused the pull request` |
| The token file cannot be read, or is empty, at a pass (the server started with it) | `the token file cannot be read` |
| With the app: the installation could not be found, or a token could not be minted | `the app could not get an installation token` |
| With the app: the mint refused with `422` | `the app is not granted the permissions it asks for (accept them on the installation)` |
| Anything else (a redirect, an answer that is not JSON) | `the pull request call failed` |

- **Rate limits.** The server makes no call before the time GitHub gave: `Retry-After` seconds from now, or `X-RateLimit-Reset`; a limit with no time waits 60 seconds.
- After a failure that is not about one suggestion (anything but a `422` when opening, and that `422` too when it says the branches cannot be read, since every open would meet it), the rest of the pass makes no more calls. A `422` for unreadable branches is not read back by head: nothing was opened.
- Every problem heals by itself: once the permission is granted, the next pass opens what is missing.
- A pass whose fetch failed makes no calls either: what the server knows of the upstream is stale.

### Status

`/syncz` ([sync.md § Status](sync.md#status-syncz)), with sync on, gains:

```json
{
  "pullRequests": "on",
  "pullRequestsPending": 1,
  "pullRequestProblem": "rate limited until 2026-12-23T16:00:00Z",
  "lastPullRequestAt": "2026-12-23T15:04:05Z",
  "pullRequestCredential": "github-app"
}
```

- `pullRequests`: `on` or `off`. With it off the other four are `0`, `null`, `null`, `null`.
- `pullRequestCredential`: `token-file` or `github-app`; the kind, never the credential.
- `pullRequestsPending`: open suggestions with no pull request known yet (not opened, or not read back since the server started), and rejects on the server whose pull request is not closed yet.
- `pullRequestProblem`: the last pass's problem, one of the phrases above, or `null`.
- `lastPullRequestAt`: the end of the last pass whose calls all succeeded, or `null`.

The sync's own `state`, `problem` and `pending` are about git only and do not change with these.

### The review screens

Each submission the data API returns (`GET /v0/submissions`, `GET /v0/submissions/{id}`) carries `pullRequest`, the data API's own field for it (`{ number, url, state }`, or `null` until one is known), when pull requests are on. With them off it has no such field. These are the list's and the detail's reads, so `pullRequest` goes only to whoever may read the waiting list ([suggestions.md § Who may do what](suggestions.md#who-may-do-what)), and never to the static site, which has no API.

The review screens learn that pull requests are on from `/syncz`'s `pullRequests` (one read per screen, which they make already for `sync`), never from a call per suggestion. The list links each suggestion's pull request, and the detail links it beside the branch; both say that merging it accepts and closing it rejects ([screens/review.md](../screens/review.md)).

## Principles

**Local:**

- **Git is the truth; GitHub's API is a notice board.** Accepting and rejecting are still a branch merged or deleted. The pull request tells people, and its close is turned into a branch delete, but no state lives only on GitHub or only in the server's memory.
- **The token does one job.** It opens and closes pull requests. It never pushes, so it needs Contents to read only (GitHub's check on a new pull request's branches), never to write, and a leaked token cannot change the data. An installation token is narrowed to exactly Metadata (read), Contents (read) and Pull requests (write) when it is minted.
- **Never twice, never lost.** Each pass asks GitHub before it opens, and opens what is missing, so a failure heals by itself.
