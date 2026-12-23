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

- [ ] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [ ] `bun run test` passes, the 137 existing tests included.
- [ ] `bun run build` and `bun run build:static` pass.
- [ ] `kubectl kustomize deploy/kustomize/base` renders, with no pull request setting set.
- [ ] Against the real GitHub API, with a fine-grained token holding only "Pull requests: Read and write" on a copy of the data repository: a suggestion's pull request opens with the title and body specified, closing it deletes the branch, a reject on the server closes it with the comment.

## Risks / unknowns

- **The token's exact permissions are from GitHub's documentation, not tried.** If opening answers `403` "Resource not accessible by personal access token", `/syncz` says `the token cannot open pull requests`; adding "Contents: Read-only" is the first thing to try, and the spec should then say so.
- **A pull request per suggestion notifies watchers per suggestion.** A burst of spam becomes a burst of pull requests (at most 6 calls a pass bounds the rate, not the total). The spam checks are as weak as before.
- **The comment after a reject is in memory only.** A restart between a reject and its pass loses the comment; GitHub still closes the pull request when the branch is deleted.

## Notes

## Follow-ups
