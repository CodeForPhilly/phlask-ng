---
status: in-progress
depends: [signed-in-avatar]
pr: null
specs:
  - specs/behaviors/pull-requests.md
  - specs/screens/review.md
  - specs/screens/account.md
upstream-specs: []
awaits:
  - a pull request, review and merge
---

# Plan: Polish before the app is shown to people (v0.4.2)

## Scope

In: a pull request's title and body say what is suggested; the review screens say how accepting works when pull requests are on, and link each suggestion's pull request; the app checked at phone size (390x844 and 360x640) and the smallest CSS fixes for what is broken; version 0.4.2.

Out: editing the titles of pull requests already open; making the in-app Accept and Reject work for anyone but the server's own computer; a redesign for small screens.

## Decisions

Found on the sandbox, 2026-12-24: a pull request opened under v0.4.1 was titled `Submission 60dc53a5c6ca7acd9126`, with a body that said only that it was a suggestion.

Made here (judgment, each in the spec):

- **The cause** is in the code, not the suggestion: the server's start pass runs before the data API is mounted, and the title was read through the API's backend, so any pull request opened by a start pass got the bare id. The title now comes from the suggestion's records, read with the sync's own reader of the clone.
- **The records, not the subject.** The subject is the commit's first line, which the sending browser writes; the records are what lands. The subject is kept as the fallback when the records cannot be read.
- **The body's summary is a fenced code block** with a fence longer than any backtick run inside, not escaped markdown: a code block fails closed.
- **Titles are written once.** The spec never kept them in step; editing would spend the pass's six calls and overwrite a reviewer's own edit.
- **The review screens learn the mode from `/syncz`'s `pullRequests`,** which they read already for `sync`; the list and the detail already carry `pullRequest` from the data API, so nothing is added to the server's answers.

## Approach

1. Specs: the pull request's title, body and "written once"; the review screens' line on how accepting works, the list's pull request links, the 403 message; phone-size rules.
2. `server/pull-request-text.ts` (title, summary, code block), `server/pull-requests.ts`, `server/data-sync.ts` (its own reader).
3. `src/lib/writes.ts` (`/syncz`'s two flags), `src/pages/ReviewPages.tsx`.
4. Phone-size checks in headless Chrome, CSS fixes, a test per fix.
5. Version 0.4.2.

## Validation

- [ ] Unit tests for every title case, the fallbacks, the summary and a hostile name
- [ ] Integration tests with the fake GitHub: a start-pass title, an edit, no name, a hostile name, a title kept
- [ ] Browser tests for the review screens with pull requests on and off
- [ ] Browser tests at phone size, an assertion per fix
- [ ] Lint, format, typecheck, tests, both builds
