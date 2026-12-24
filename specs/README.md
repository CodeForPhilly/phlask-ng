# Specs

What should be true of phlask-ng. A spec changes before the code does: a change of behavior starts as a change here, and the code is then brought to match it. Work in flight is a plan in [`plans/`](../plans/).

The first features (the map, the data copy, the static demo) were built before this folder existed; the [README](../README.md) describes them. New features start here.

| Spec | What it covers |
| --- | --- |
| [behaviors/suggestions.md](behaviors/suggestions.md) | Suggesting a place or a correction, reviewing it, who may do what, the data's policy, spam, the static site |
| [behaviors/sync.md](behaviors/sync.md) | Pushing every write to the data's upstream and following it (`PHLASK_DATA_SYNC`): what is pushed, accepting in the data repository, divergence, failures, `/syncz` |
| [behaviors/pull-requests.md](behaviors/pull-requests.md) | A pull request on GitHub for each suggestion (`PHLASK_DATA_PULL_REQUESTS`): opening, closing on GitHub as a reject, closing after a reject on the server, the token, failures |
| [behaviors/pending.md](behaviors/pending.md) | Suggestions waiting, on the map: who sees them, the one request for the whole map (the data API's list with `include=changes`), its headers, the points of suggested new places, freshness |
| [behaviors/sign-in.md](behaviors/sign-in.md) | Signing in with GitHub to see the waiting list (`PHLASK_AUTH_PROVIDERS`), sessions, roles, `/auth/me`, and the GitHub App that also opens the pull requests |
| [screens/suggest.md](screens/suggest.md) | The suggestion form on the map |
| [screens/review.md](screens/review.md) | The review screens for maintainers |
| [screens/pending.md](screens/pending.md) | The map's marks, the Pending suggestions filter, suggested new places, and the diffs in a place's panel |
| [screens/phone.md](screens/phone.md) | Every screen at phone size: no sideways scroll, nothing overlapping, 44-pixel tap targets, no text cut off |
| [screens/account.md](screens/account.md) | Who is signed in, at the end of every screen's header: the avatar and name, Sign in and Sign out |
| [deployment.md](deployment.md) | The app server as a container image and a Kubernetes base: settings, the data volume, health, what a cluster does not protect |

The record shape is not specified here: it is the JSON Schema contract in [`contracts/`](../contracts/), and the data API (`gitsheets-api`) is specified in its own repository.
