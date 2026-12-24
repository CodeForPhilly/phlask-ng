---
status: in-progress
depends: [signed-in-avatar]
pr: null
specs:
  - specs/behaviors/pull-requests.md
  - specs/screens/review.md
  - specs/screens/account.md
  - specs/screens/phone.md
  - specs/behaviors/suggestions.md
  - specs/deployment.md
upstream-specs: []
awaits:
  - a pull request, review and merge
---

# Plan: Polish before the app is shown to people (v0.4.2)

## Scope

In: a pull request's title and body say what is suggested; the review screens say how accepting works when pull requests are on, and link each suggestion's pull request; the app checked at phone size (390x844 and 360x640) and the smallest CSS fixes for what is broken; a suggestion's commit authored by the app from settings (added by the coordinator during the work); stale statements in the README and the base's volume comment; version 0.4.2.

Out: editing the titles of pull requests already open; making the in-app Accept and Reject work for anyone but the server's own computer; a redesign for small screens.

## Decisions

Found on the sandbox, 2026-12-24: a pull request opened under v0.4.1 was titled `Submission 60dc53a5c6ca7acd9126`, with a body that said only that it was a suggestion.

Made here (judgment, each in the spec):

- **The cause** is in the code, not the suggestion: the server's start pass runs before the data API is mounted, and the title was read through the API's backend, so any pull request opened by a start pass got the bare id. The title now comes from the suggestion's records, read with the sync's own reader of the clone.
- **The records, not the subject.** The subject is the commit's first line, which the sending browser writes; the records are what lands. The subject is kept as the fallback when the records cannot be read.
- **The body's summary is a fenced code block** with a fence longer than any backtick run inside, not escaped markdown: a code block fails closed.
- **Titles are written once.** The spec never kept them in step; editing would spend the pass's six calls and overwrite a reviewer's own edit.
- **Confirmed on the sandbox the same day** (from the coordinator): two edits made through the map got `Suggest an edit to <name> (water/<id>)` from the server; the bare id was on a suggestion that waited about a day while pull requests could not be opened and got its pull request after a restart. That is the start-pass case above; a test opens one late after a restart on the same volume and compares it with one opened at once.
- **The commit author** is `PHLASK map <phlask-map@noreply.invalid>` by default: `.invalid` is reserved never to exist, and `noreply.invalid` is the host the data API already uses. Only an anonymous submission's author is replaced (every suggestion is one); accepts and rejects keep `local-maintainer`. The gitsheets warning came from the review check's trial merge, not from a commit: the clone's `user.name` and `user.email` are now set at start.
- **The review screens learn the mode from `/syncz`'s `pullRequests`,** which they read already for `sync`; the list and the detail already carry `pullRequest` from the data API, so nothing is added to the server's answers.

## Approach

1. Specs: the pull request's title, body and "written once"; the review screens' line on how accepting works, the list's pull request links, the 403 message; phone-size rules.
2. `server/pull-request-text.ts` (title, summary, code block), `server/pull-requests.ts`, `server/data-sync.ts` (its own reader).
3. `src/lib/writes.ts` (`/syncz`'s two flags), `src/pages/ReviewPages.tsx`.
4. Phone-size checks in headless Chrome, CSS fixes, a test per fix.
5. Version 0.4.2.

## Validation

- [x] Unit tests for every title case, the fallbacks, the summary and a hostile name (`test/pull-request-text.test.ts`)
- [x] Integration tests with the fake GitHub: a start-pass title, opened late after a restart, an edit, no name, a hostile name, a title kept
- [x] Browser tests for the review screens with pull requests on, sync only, and sync off (`test/review-modes.browser.test.ts`)
- [x] Browser tests at phone size, every check at both sizes (`test/phone.browser.test.ts`); each fix shown to fail without it
- [x] The commit author and the warning, in a child process (`test/commit-author.integration.test.ts`)
- [x] Lint, format, typecheck, tests, both builds (the static build on freshly built sample data: this worktree's `.data` sample predates the geometry the export needs)

Not verified: a real GitHub (the fake stands in), a real phone (headless Chrome emulating one), and the basemap's own tiles at phone size.
