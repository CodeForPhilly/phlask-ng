---
status: in-progress
depends: [server-on-sandbox]
pr: null
specs:
  - specs/behaviors/sync.md
  - specs/deployment.md
  - specs/behaviors/suggestions.md
  - specs/screens/review.md
upstream-specs:
  - gitsheets:specs/behaviors/push-sync.md
awaits: []
---

# Plan: Sync the data with its upstream (v0.2.0)

## Scope

In: a setting, off by default, that makes the app server push every suggestion, accept and reject to the data's upstream at once and follow the upstream on a timer; accepting by merging a suggestion's branch in the data repository; divergence; failures that never fail a request and are retried and shown; `/syncz`; the review screens' note; the ConfigMap's commented example; the spec, the README, the version (0.2.0).

Out: a webhook to wake the sync; sign-in; pull requests opened by the server (the data API's GitHub mirror does that, with a token); more than one replica; backups; tagging the release; a deploy key with write access (a person makes it).

Asked by Chris Alfano, 2026-12-22: "there should be an option to turning on pushing/syncing and when that's on everything should be aggressively synced to the remote."

## Implements

- [specs/behaviors/sync.md](../specs/behaviors/sync.md): all of it.
- [specs/deployment.md](../specs/deployment.md): the two settings, the deploy key's write access, the data folder with sync on, `/syncz`, the base.
- [specs/behaviors/suggestions.md § Publishing](../specs/behaviors/suggestions.md#publishing), § Who may do what, § The app server.
- [specs/screens/review.md](../specs/screens/review.md): the note and the branch with sync on.

## Approach

1. **Spec** first: `specs/behaviors/sync.md`, and the lines in the other specs that said the server never pushes.
2. **Settings**: `PHLASK_DATA_SYNC` (`off`, `on`) and `PHLASK_DATA_SYNC_INTERVAL` (seconds, `0` off) in `server/settings.ts`, each refused when it would go unused.
3. **Sync**: `server/data-sync.ts`. Plain git against `origin` (the bare clone's own remote), a fetch into `refs/phlask-ng/fetched/…`, what was last seen in `refs/remotes/origin/…`, the three-way rules of the spec, pushes that only move forward, lease-guarded deletes, one lock shared with the API's writes (the backend is wrapped), a queue of passes, the status.
4. **Server**: `startAppServer` takes the sync, wraps the backend, answers `/syncz`, fetches before an accept; `scripts/serve.ts` makes it and runs the first pass before listening; `data:pull` refuses with sync on; the dev server says it does not sync.
5. **Review screens**: read `/syncz`; the note and the branch with sync on.
6. **Tests** on local bare repositories as the upstream, with a hook that refuses anything but a fast-forward, and a spy on every git command.
7. **Deploy files, README, version** 0.2.0.

## Validation

- [ ] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [ ] `bun run test` passes: the 114 tests of v0.1.0 and the new ones.
- [ ] `bun run build` and `bun run build:static` pass.
- [ ] `kubectl kustomize deploy/kustomize/base` renders, with sync off.
- [ ] The image builds and one pass runs end to end against a bare upstream over a file path.
- [ ] On the sandbox cluster, with a deploy key with write access on a copy of the data repository: a suggestion's branch appears there, a merge there reaches the map.

## Risks / unknowns

- **Squash and rebase merges on GitHub are not accepts.** The data API reads "accepted" by ancestry. Said in the spec and the README; the repository could allow only merge commits.
- **A write key on the pod.** With sync on, whoever can read the Secret can push to the data repository (forward only on a protected branch, anything otherwise). Branch protection on the data repository's `main`, allowing the deploy key, would bound it.
- **Public branches from the public.** Every suggestion becomes a branch in the data repository as soon as it is sent. No pull request is opened, so nobody is notified, but anyone who can read the repository sees it.

## Notes

## Follow-ups
