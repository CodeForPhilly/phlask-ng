---
status: in-progress
depends: [sync-to-remote]
pr: null
specs:
  - specs/behaviors/pull-requests.md
  - specs/behaviors/sync.md
  - specs/deployment.md
  - specs/behaviors/suggestions.md
  - specs/screens/review.md
upstream-specs:
  - gitsheets-api:specs/api/http.md
awaits:
  - a pull request, review and merge
  - a trial against the real GitHub API with a fine-grained token on a copy of the data repository
---

# Plan: A pull request for each suggestion (v0.3.0)

## Scope

In: a setting, off by default, that makes the app server open a GitHub pull request for each suggestion's branch once sync has pushed it; reading a pull request closed without merging as a reject, and deleting the branch with the v0.2.0 lease; closing the pull request after a reject on the server; the token as a file, redacted everywhere; rate limits; `/syncz` fields; the pull request's link on the review detail; the base's optional token Secret and commented example; the specs, the README, the version (0.3.0).

Out: calling the merge API (an accept stays a merge commit); git over the token (the deploy key stays); a webhook; a setting for the public address (the first allowed host is used); posting the reviewer's reason; persisting anything about pull requests on disk; tagging the release; making the token (a person makes it).

Background, 2026-12-23: the data repository now lets `main` change only through a pull request merged with a merge commit, so accepting on GitHub is the way, and a deploy key cannot open a pull request.

## Implements

- [specs/behaviors/pull-requests.md](../specs/behaviors/pull-requests.md): all of it.
- [specs/behaviors/sync.md § Status](../specs/behaviors/sync.md#status-syncz): the four new fields.
- [specs/deployment.md](../specs/deployment.md): the three settings, the token, the Secret.
- [specs/screens/review.md](../specs/screens/review.md): the link.

## Approach

1. **Spec** first: `specs/behaviors/pull-requests.md`, and the lines in the other specs that point to it.
2. **Settings**: `PHLASK_DATA_PULL_REQUESTS`, `PHLASK_DATA_GITHUB_TOKEN_FILE`, `PHLASK_DATA_GITHUB_API` in `server/settings.ts`, each refused when unused or unusable; the upstream parsed to `owner/repo`.
3. **Pull requests**: `server/pull-requests.ts`, HTTP only (`fetch`, no redirects, 20 s limit, a call budget per pass, back-off with an injectable clock, redaction). It gets the open suggestions from the sync and answers which to reject; git stays in `server/data-sync.ts`, which runs the step after each pass's pushes, deletes rejected branches under its lock, and pushes the deletes.
4. **Server**: `scripts/serve.ts` reads the token file at start and builds the review link from `PHLASK_ALLOWED_HOSTS`; the wrapped backend adds `pullRequest` to submissions and queues the close after a reject.
5. **Review detail**: the link beside the branch.
6. **Tests**: a fake GitHub API on 127.0.0.1 that records every call and can answer 401, 403 with rate-limit headers, 422, or be down; local bare repositories as the upstream.
7. **Deploy files, README, version** 0.3.0.

## Validation

- [x] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [x] `bun run test` passes: 160 tests across 16 files (v0.2.0: 137 across 15).
- [x] `bun run build` and `bun run build:static` pass (the static build on a fresh `PHLASK_DATA_DIR`, as in v0.2.0).
- [x] `kubectl kustomize deploy/kustomize/base` renders the same four objects, the token Secret volume optional, with no pull request setting set.
- [ ] `bun scripts/serve.ts` end to end with pull requests on. Not run: the settings take only a github.com upstream, and nothing here may reach GitHub; the server's parts are run together in the integration tests (`startAppServer` with the sync and the pull requests, against a fake API), and `serve.ts` itself only for its refusals.
- [ ] Against the real GitHub API, with a fine-grained token holding only "Pull requests: Read and write" on a copy of the data repository: a suggestion's pull request opens with the title and body specified, closing it deletes the branch, a reject on the server closes it with the comment.

## Risks / unknowns

- **The token's exact permissions are from GitHub's documentation, not tried.** If opening answers `403` "Resource not accessible by personal access token", `/syncz` says `the token cannot open pull requests`; adding "Contents: Read-only" is the first thing to try, and the spec should then say so.
- **A pull request per suggestion notifies watchers per suggestion.** A burst of spam becomes a burst of pull requests (at most 6 calls a pass bounds the rate, not the total). The spam checks are as weak as before.
- **The comment after a reject is in memory only.** A restart between a reject and its pass loses the comment; GitHub still closes the pull request when the branch is deleted.

## Notes

- **Setting names.** `PHLASK_DATA_PULL_REQUESTS` (`off`, `on`), `PHLASK_DATA_GITHUB_TOKEN_FILE` (a path, like `PHLASK_DATA_SSH_KEY`), `PHLASK_DATA_GITHUB_API` (default `https://api.github.com`), beside the other `PHLASK_DATA_*` settings. Each is refused when it would go unused, as v0.2.0's are.
- **The review link.** No setting names the public address; the first `PHLASK_ALLOWED_HOSTS` name over `https://` is used, and with none the body has no link. A `PHLASK_PUBLIC_URL` would be the cleaner answer if a deployment ever serves several names.
- **Nothing on disk.** The data API's mirror keeps a record per pull request; here every pass lists the open pull requests and asks by head before opening, so there is no record to lose or migrate. The cost is one list call per pass, and two calls (by head, open) per new suggestion. The list reads the first 100 open pull requests only; past that, the lookup by head still finds an open one, so none is opened twice.
- **Reject rule.** A pull request closed without merging, whose head is the suggestion's head, rejects it: the local branch is deleted with a compare-and-swap on that head, and the upstream branch with the v0.2.0 lease. Chosen over waiting for a person's "Delete branch" because a branch left behind would be copied in again by every new volume and need the closed pull request read again to reject it; deleting keeps "branch deleted upstream = rejected" the one rule. A test pushes to the branch after the close: the server keeps it and opens a new pull request.
- **Squash merges.** A merged pull request whose head is not in the data branch is remembered (in memory) so it is not asked about again while the head stays the same; the suggestion stays open, as v0.2.0 says.
- **The comment after a local reject** is fixed text, not the reviewer's reason: the local backend does not keep the reason either.
- **Conventions from gitsheets-api's mirror** (`dist/src/github/text.js`, `api.js`, `mirror.js`): the inert title cut to 100 characters with `Submission <id>` as fallback, `maintainer_can_modify: false`, a 422 on open read back by head, a 422 on close taken as done, same-repository heads only, rate limits from `Retry-After` or `X-RateLimit-Remaining: 0` with `X-RateLimit-Reset`, no redirects with the token, token shapes redacted. Reimplemented, not imported: the package does not export them.
- **Validation counts** (2026-12-23): lint clean (64 files); format clean; types clean; `bun run test` 160 pass, 0 fail across 16 files: 4 new settings tests, 1 new base test, and 18 in `test/pull-requests.integration.test.ts` (off makes no call; one per suggestion with the title and body; a second pass opens none; a new volume opens none or the missing one; 422 read back and 422 shown; closed on GitHub rejects with the lease; closed then added to is kept with a new pull request; merged with a merge commit calls nothing more; a local reject comments once and closes; 401, 403 and down keep the request at 201 and recover; a rate limit's reset and Retry-After respected with a hand-moved clock, and the 6-call budget; redaction; token file errors; five start refusals of `scripts/serve.ts`; the token nowhere but the Authorization header; nothing forced).

## Follow-ups

- Tracked as: unchecked validation box above: a trial against the real GitHub API with a fine-grained token, which also settles the token's permissions (plan risk).
- Tracked as: unchecked validation box in [sync-to-remote](sync-to-remote.md): the image pass and the sandbox trial, now with pull requests on.
