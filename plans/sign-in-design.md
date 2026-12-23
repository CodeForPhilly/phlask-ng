---
status: done
depends: [pull-request-per-suggestion]
pr: 8
specs:
  - specs/behaviors/suggestions.md
  - specs/behaviors/pull-requests.md
  - specs/screens/review.md
  - specs/deployment.md
upstream-specs: []
awaits: []
---

# Plan: Sign-in and authorization for the app server (design exploration)

**Decided, 2026-12-23:** the operator chose approach A, all of it ("let's do all of A"). Stages 1 and 2 are the work of [github-app-sign-in](github-app-sign-in.md) (v0.4.0); stages 3 and 4 are the next release. The decisions and their dates are recorded there. This note stays as the exploration it was.

This is a design note, not yet a plan of work. The repo has no folder for design explorations, so it lives here as a plan with status `draft`. Nothing in it is built. When an approach is chosen, the specs change first and this file becomes that work's plan.

## Scope

In: how a maintainer signs in to the app server, how the server decides who may read the waiting list (`/review`, `GET /v0/submissions`), accept and reject, and whether one GitHub registration can do that and the server's own GitHub writes. Two or three approaches, compared, with a recommendation and a first step.

Out: building any of it; accounts for people who suggest (suggesting stays anonymous); any change to the static site's build.

## The direct answer

**Yes. One GitHub App can do both.** The same registration mints installation tokens, which act as the app (opening pull requests, and pushing git over HTTPS if given Contents access), and user access tokens, which sign a person in and act as that person, limited to what both the person and the app may do. An OAuth App can sign people in but cannot act as itself, so it cannot replace the server's token without a person's account behind it.

**GitHub's own permissions can drive the server's rules.** With either token, the server can ask GitHub what role a person has on the data repository (`read`, `triage`, `write`, `maintain`, `admin`), and map that to its endpoints.

**The static site cannot sign anyone in by itself.** GitHub's web flow needs a client secret at the token exchange, and GitHub's token endpoint does not answer CORS pre-flight requests, so a browser-only page cannot finish sign-in. Some server must hold the secret.

Sources for every claim above are in [What GitHub's documentation says](#what-githubs-documentation-says).

## Approach

### Today, in one paragraph

Anyone can read the waiting list. Accept and reject on the server answer `403` unless the request comes from the pod's own loopback ([`server/authorize.ts`](../server/authorize.ts)). With sync and pull requests on, the server pushes each suggestion's branch over SSH with a write deploy key, and opens a pull request with a fine-grained personal access token. A person accepts by merging that pull request on GitHub with a merge commit, and rejects by closing it. The data repository's `main` takes changes only by pull request. There is no session, cookie or user anywhere.

### What GitHub's documentation says

Checked on 2026-12-23. Each line links its page.

**Installation access tokens (the app acting as itself)**

- Minted by `POST /app/installations/{id}/access_tokens`, authenticated with a JSON web token the app signs with its private key. They expire after 1 hour. A request can narrow a token to some repositories and some permissions; it can never exceed what the app was granted. ([iat])
- Usable for git over HTTPS as `https://x-access-token:TOKEN@github.com/owner/repo.git`, when the app has the Contents permission. Requests made with one are attributed to the app. ([iat-auth])
- An installation token "identifies the app as a GitHub App bot account". ([diff])
- Opening and closing a pull request need "Pull requests: write"; merging one (`PUT …/pulls/{n}/merge`, and the newer `merge-async`) needs "Contents: write". Both kinds of token work for these. ([perm]) The merge API takes `merge_method: merge`, which matches the data repository's merge-commit-only rule. ([pulls]) **Correction, 2026-12-23:** opening a pull request also needs "Contents: read". On the sandbox, `POST /repos/{owner}/{repo}/pulls` with an installation token holding only Metadata (read) and Pull requests (write) was refused with `422 Validation Failed (not all refs are readable)`: GitHub checks that the token can read the head and base branches. The push itself still goes over SSH with the deploy key ([specs/deployment.md § The GitHub App](../specs/deployment.md#the-github-app)).
- A ruleset's bypass list can include GitHub Apps ([rules-ui]). The REST API also lists `DeployKey` and `User` as bypass actor types, and a `pull_request` bypass mode, which does not apply to deploy keys ([rules-api]).

**User access tokens (a person signed in through the app)**

- Web flow: send the person to `github.com/login/oauth/authorize`, then exchange the code at `github.com/login/oauth/access_token` with the client secret. PKCE (`code_challenge`, `S256` only) is supported. ([uat]) GitHub recommends PKCE but does not require it, and "does not distinguish between public and confidential clients". ([pkce])
- Device flow: must be enabled in the app's settings and needs no client secret ([uat], [oauth-auth]). GitHub advises against enabling it outside constrained environments, because it has no redirect URL and so is easy to phish with ([oauth-bp]).
- Expiry: user access tokens expire after 8 hours by default; refresh tokens after 6 months ([uat]). GitHub "strongly encourages" expiring tokens ([app-bp]).
- Limit: "a user access token can only access resources that both the user and app can access" ([uat]). The app must be installed on an account to reach its resources ([obo]).
- Attribution: requests on behalf of a user "will be attributed to that user", shown with the app's badge ([obo]).
- At sign-in a person grants the app: verify their identity, know which resources they can access, and act on their behalf, never beyond the app's own permissions ([authz]). They can revoke it at any time ([authz]); the app then gets a `github_app_authorization` webhook ([hooks]).
- A GitHub App can have up to 10 callback URLs ([callback]).

**Asking what a person may do**

- `GET /repos/{owner}/{repo}/collaborators/{username}/permission` returns `permission` (`admin`, `write`, `read` or `none`, with maintain mapped to write and triage to read) and `role_name` (the real role, custom roles included) ([collab]). It needs "Metadata: read", and both installation and user tokens may call it ([perm]).
- `GET /repos/{owner}/{repo}` with the person's own token returns a `permissions` object (`admin`, `maintain`, `push`, `triage`, `pull`) ([repos]); it also needs only "Metadata: read" ([perm]).

**OAuth Apps versus GitHub Apps**

- "In general, GitHub Apps are preferred over OAuth apps." OAuth Apps use scopes, not granular permissions; a GitHub App can also act independently of a user, and keeps working if the person who installed it leaves. ([diff])
- An OAuth App reaches a private repository only through the `repo` scope, which "grants full access to public and private repositories" of the person; no scope narrows it to one repository ([scopes]).

**A browser-only static site**

- "CORS pre-flight requests (OPTIONS) are not supported at this time" on the OAuth endpoints ([oauth-auth]).
- "Client secrets are required to generate access tokens for your app, unless your app uses the device flow." A public client "cannot secure your client secret" and would have to ship it in its code. ([oauth-bp])

### Approach A: one GitHub App for everything

One GitHub App, owned by the organization, installed on the data repository only.

**What the person sees.** On `/review`, a "Sign in with GitHub" button. GitHub's page asks them to authorize the app (identity, resources, act on their behalf). Back on `/review`, a maintainer sees the list and, in a later stage, working Accept and Reject buttons. A visitor who is not a maintainer sees "You need access to the data repository to review suggestions." The map and the suggestion form do not change and ask for nothing.

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as App server
  participant G as GitHub
  B->>S: GET /auth/github/login
  S-->>B: set pre-login cookie (state, PKCE verifier); redirect to github.com/login/oauth/authorize
  B->>G: person authorizes the app
  G-->>B: redirect to /auth/github/callback?code&state
  B->>S: callback (state checked against the cookie)
  S->>G: POST login/oauth/access_token (client id, client secret, code, verifier)
  G-->>S: user access token (8 h)
  S->>G: GET /user, then GET /repos/{data repo} with the user token
  G-->>S: login, permissions
  S-->>B: session cookie; redirect to /review
  Note over B,S: later: POST /api/v0/submissions/{id}/accept
  S->>G: PUT /repos/{data repo}/pulls/{n}/merge, merge_method=merge, with the user token
  G-->>S: merged (attributed to the person)
  S->>G: next sync fetch: main fast-forwards, the suggestion reads as accepted
```

**Secrets, and where they live.** The app's private key (mints installation tokens), its client secret (finishes sign-in), and a session secret. Each is a file from a SealedSecret, read the way the token file is today. The app id, client id and installation id are not secret and go in the ConfigMap.

**What it replaces.** The installation token replaces the personal access token for pull requests: same calls, permissions "Pull requests: write" and "Contents: read" (the second found needed on 2026-12-23, above). The data API already ships a helper that mints and caches installation tokens (`gitsheets-api`, `dist/src/github/app-token.js`, `githubAppToken`), and its own GitHub mirror pushes git over HTTPS with one. So the deploy key can be retired too, by giving the app "Contents: write" and pushing over HTTPS. That is optional; keeping SSH changes nothing.

**How each endpoint decides.** `authorize` already receives the request, so it can read a session cookie and tell the submissions routes from the map's reads by path. My proposal (judgment):

| Endpoint | Who | Why |
| --- | --- | --- |
| Map data (`read` on records) | Anyone | Unchanged |
| `submit` | Anyone, with the spam checks | Unchanged |
| `GET /v0/submissions`, `GET /v0/submissions/{id}` | Signed in, with `read` or more on the data repository | Such a person can already see the suggestions' branches and pull requests on GitHub, so the app shows them nothing new |
| `accept` | Signed in, with `write` or more | GitHub requires write to merge, and checks it again on the merge call |
| `reject` | Signed in, with `write` or more (or `triage`; open question) | Closing the pull request is the reject |
| `write` (direct writes) | Nobody through the public address | The app never sends one |
| Any action from the pod's loopback | `local-maintainer`, as today | Keeps `kubectl port-forward` and every contributor's laptop working |

The role is read at sign-in and kept in the session with the time it was read. It is read again when it is older than a few minutes, or before every accept and reject (judgment: 5 minutes for reads). For accept and reject the merge or close call itself is the final check, because GitHub refuses a person who lost access.

**Accept and reject as the person, not the app.** An accept calls the merge API with the person's user token, then lets the next sync fetch read the merge as it reads a merge done on GitHub. A reject closes the pull request with the person's token, which today's code already turns into a reject. The server never merges in its own clone and pushes `main`: the ruleset refuses that push, and should keep refusing it.

**Sessions.** A cookie, not a bearer token, because the app and the API share one origin. The cookie holds an opaque random id; `HttpOnly`, `Secure`, `SameSite=Lax`, prefixed `__Host-`. The session (login, role, when it was read, and the user token for accept and reject) lives in memory, or in a small file on the volume if sessions should survive a restart. One pod makes either safe. No refresh token is kept: a session ends when the user token does, 8 hours at most. CSRF: `SameSite=Lax`, plus the `Origin` check the server already does, required on every `POST`; there is no CORS. Sign-in uses `state` and PKCE.

**Failure modes.**

| What happens | Effect |
| --- | --- |
| GitHub is down | No one new can sign in; sessions keep reading the list until their role is due for a re-read, then are asked to sign in again. Accept and reject fail with a message. Suggestions are taken and pushed later, as today |
| A person revokes the app | GitHub sends a `github_app_authorization` webhook ([hooks]); without a webhook, the server finds out at the next role re-read or accept, when the token is refused (expected, not confirmed), and ends the session |
| The app is suspended or uninstalled | A suspended app "cannot access resources" of the account ([suspend]); uninstalling is expected to do the same (not confirmed). Pull requests stop being opened, `/syncz` says so, suggestions still land in the clone. Nobody can review in the app until it is back |
| A person is removed from the repository mid-session | They keep reading the list until the next role re-read (minutes); accept and reject fail at once, at GitHub |
| The private key leaks | Rotate it in the app's settings and reseal; see Risks |

**Cost.** To build (judgment): four routes (`/auth/github/login`, `/callback`, `/logout`, `/me`), a session store, a new `authorize` branch, the review screen's sign-in and signed-in states, the installation-token swap, and tests against a fake GitHub on `127.0.0.1` like the one the pull request tests use. A week or two of focused work in stages. To run: nothing extra on the cluster; GitHub's API is free at this volume. One more thing to own: the app registration and its keys.

**A new contributor.** Nothing changes. Sign-in is off unless its settings are set, like sync and pull requests. The sample data mode, the dev server and `vite preview` never sign anyone in, and the loopback rule still makes the person at the keyboard `local-maintainer`. Someone who wants to work on sign-in itself runs the tests (fake GitHub), or registers a free GitHub App of their own.

### Approach B: keep the server's writes, add sign-in only

The deploy key and the personal access token stay exactly as they are. A separate registration signs people in.

**What the person sees.** The same as A.

**Sequence.** The sign-in is A's first nine steps. Accept and reject call the merge or close API with the person's user token, as in A. Pull requests are still opened with the personal token.

**The catch.** A user token can do only what both the person and the app may do. To merge as the person, the sign-in app must itself be granted "Contents: write" and "Pull requests: write" on the data repository, and be installed there. At that point it is a GitHub App installed with write access, and could mint installation tokens as well: it is approach A with the old token left in place. Done with an OAuth App instead, the person must grant `repo`, which reaches every private repository they have ([scopes]), and the server holds that.

So B in practice is one of two things:

- **B1, sign-in to read only.** A GitHub App with "Metadata: read" and nothing else. It gates the waiting list; accept and reject stay on GitHub. Secrets: client secret and session secret only, no private key. This is small and safe, and it is A's first stage.
- **B2, a second registration with write.** Two credentials with write (the old token and the app), two things to rotate, nothing gained over A.

Everything else (endpoint rules, sessions, failures, contributor setup) is as in A.

### Approach C: an identity layer for the static site too

The app server would become a backend for the static site: GitHub Pages loads, calls the server cross-origin to sign in, and then reads the waiting list from it.

**What the person sees.** A sign-in button on GitHub Pages that bounces through the server and back.

**Why I think it is a bad idea (judgment):**

- The static site has no API on purpose: it is a preview with no server behind it. With this, its review screens would depend on the server, and the server already serves the same app with the same screens.
- It cannot be done without a server anyway: the client secret must live somewhere, and GitHub's token endpoint has no CORS pre-flight ([oauth-auth], [oauth-bp]). The device flow needs no secret, but GitHub advises against it for this ([oauth-bp]), and whether its endpoints answer a browser's cross-origin call is not confirmed.
- Cross-origin sign-in needs either a third-party cookie (`SameSite=None`, which browsers increasingly block; judgment, not from GitHub's docs) or a bearer token kept in the page's script storage, where any injected script can read it. It also needs CORS on the data API, which sends none today, and widens CSRF to a second origin.
- Identity there would guard nothing: the static export publishes every field of every record already ([`server/static-export.ts`](../server/static-export.ts)).

If a person on GitHub Pages ever needs to review, a plain link to the app server's `/review` does it, as a top-level navigation on the server's own origin.

### Who shows in the data repository

| How an accept happens | Who GitHub shows | The merge commit's author |
| --- | --- | --- |
| A person merges on GitHub (today) | That person | That person |
| The server merges with the person's user token (A, B) | That person, with the app's badge ([obo]) | Made by GitHub for the merge; the exact author shown is not confirmed |
| The server merges with an installation token | The app's bot account ([diff]) | The person's name would appear only if the server wrote it into the message |
| The server merges in its clone and pushes (local accept today) | Refused by the ruleset; locally `local-maintainer` at a no-reply address | `local-maintainer` |

So "as the user" keeps the audit trail as good as merging on GitHub. "As the app" loses who decided. My recommendation is that the app never accepts as itself.

**Signed-in people's suggestions.** A signed-in person's suggestion could carry their GitHub login as the commit author, with GitHub's no-reply address ([email]), or as a `Co-authored-by:` trailer ([coauthor]). The pull request itself would still be opened by the app. I think it should not, by default (judgment): git history is permanent and copied by every clone; the project's rule is that commits carry nothing about the request; and the reviewers' interest is the place, not the person. An opt-in "credit me" box could come later, using only the no-reply address and never a real email.

### Comparison

| | A: one GitHub App | B1: sign-in to read | B2: second app with write | C: static site too |
| --- | --- | --- | --- | --- |
| Registrations | 1 | 1, plus today's token | 1, plus today's token | As A or B, plus CORS |
| Secrets on the server | Private key, client secret, session secret | Client secret, session secret | Both sets | As A or B |
| Replaces the personal token | Yes | No | No | As A or B |
| Can retire the deploy key | Yes, optional | No | No | As A or B |
| Gates the waiting list | Yes | Yes | Yes | Yes, and on Pages |
| Accept and reject in the app | Yes, as the person | No, on GitHub | Yes, as the person | As A |
| Audit trail | The person | The person (on GitHub) | The person | The person |
| Static site | Unchanged | Unchanged | Unchanged | Depends on the server |
| Build cost (judgment) | Medium, in stages | Small | Medium | Large |
| Contributor setup | Unchanged | Unchanged | Unchanged | Unchanged, but more to test |

### Recommendation

**Approach A, built in stages, with B1 as the first stage.** One GitHub App is what the operator asked for, and the docs support it: it signs people in, reads their role on the data repository, opens pull requests as itself, and merges as the person. It retires the personal access token. It needs no second credential with write. Each stage is useful alone, so we can stop after any of them.

1. **First step, ships alone: sign-in to read.** Register one GitHub App, owned by the organization, with "Metadata: read" only, installed on the data repository only. Add sign-in on the app server (web flow with `state` and PKCE), a session cookie, and the rule that the waiting list needs `read` or more. Accept and reject are unchanged. Off by default; the sample data needs none of it. Secrets: the client secret and a session secret.
2. The same app gets "Pull requests: write" and "Contents: read" (the second found needed on 2026-12-23: GitHub will not open a pull request for a token that cannot read its branches); installation tokens replace the personal token. The pull request code keeps its calls and changes only where the token comes from.
3. If wanted: the app gets "Contents: write"; Accept and Reject in the app call GitHub as the signed-in person.
4. If wanted: git over HTTPS with installation tokens, and the deploy key retired.

Stage 1 needs a public address for the callback URL. Today the first `PHLASK_ALLOWED_HOSTS` name stands in for it; a `PHLASK_PUBLIC_URL` setting, already noted as the cleaner answer in [pull-request-per-suggestion](pull-request-per-suggestion.md), would be added here.

## Implements

Nothing yet. A chosen approach would change [specs/behaviors/suggestions.md § Who may do what](../specs/behaviors/suggestions.md#who-may-do-what) and its "No accounts in this version" principle, [specs/screens/review.md](../specs/screens/review.md), [specs/behaviors/pull-requests.md § The token's permissions](../specs/behaviors/pull-requests.md#the-tokens-permissions) (stage 2), and [specs/deployment.md](../specs/deployment.md) (settings, Secrets, "Not built").

## Validation

- [ ] The operator picks an approach and answers the open questions.

## Risks / unknowns

**If the server is compromised, what its credentials can do:**

| Approach | Stored credentials | What an attacker gets |
| --- | --- | --- |
| Today | Deploy key with write; personal token (Pull requests: write; Contents: read is needed too, found 2026-12-23) | Push any branch the ruleset allows (not `main`); open, comment on and close pull requests, shown as the token's owner |
| A, stage 1 | Client secret; live user tokens (Metadata: read) | Read the data repository's metadata as each signed-in person, for up to 8 hours. The client secret alone mints nothing without a person authorizing |
| A, stages 2 to 4 | Also the private key; user tokens with Contents and Pull requests write | Mint installation tokens with every permission the app has, on every repository it is installed on, until the key is rotated: push branches, open and close pull requests, merge them if the ruleset allows the app; and act as each signed-in maintainer, within the app's permissions, for up to 8 hours |
| B2 | Today's set plus A's | Both |
| B with an OAuth App | User tokens with `repo` | Every private repository of every maintainer who signed in ([scopes]). The strongest reason to avoid it |
| C | As A or B | The same, reachable from a second origin |

Limits that apply to A (judgment): install the app on the data repository only; grant the fewest permissions each stage needs ([app-bp]); mint each installation token narrowed to the one permission a call needs ([iat]); never store refresh tokens; keep the app out of the ruleset's bypass list, so even its key cannot change `main` without a pull request.

**What a person grants at sign-in:** that the app may verify their identity, know which resources they can access, and act on their behalf, never beyond the app's own permissions ([authz]). At stage 1 that is "Metadata: read" on one repository; at stage 3 it includes merging pull requests on it.

**Not confirmed in GitHub's documentation:**

- Whether the client secret can be left out of the web flow when PKCE is used. The docs list it as required, and GitHub calls every client confidential.
- Whether GitHub's token or device-flow endpoints can be called from a browser at all. The docs say only that CORS pre-flight is not supported.
- Whether uninstalling the app revokes tokens already minted, and how fast. The docs say only that a suspended app cannot reach the account's resources.
- How fast a person removed from the repository loses access through a user token already issued. The docs say the token reaches only what the person can, not when that is checked.
- Whether the collaborator permission endpoint counts access through teams and the organization's base role. It returns `role_name` including custom roles; team membership is stated only for the collaborators list.
- Who GitHub shows as the merge commit's author and as "merged by" when the merge API is called with a user token. The docs say requests are attributed to the user.
- The bot account's name and email for commits made with an installation token.
- Whether an `http://localhost` callback URL is allowed.
- Whether adding a permission to an installed app needs the installer to approve it again. As GitHub describes it, yes: the app's owner adds the permission in the app's settings, and the organization then accepts the new permission on the installation; until then the installation keeps the old ones. Contents (read) is the first such change (2026-12-23); the acceptance is to be seen on the sandbox.
- The deploy key as a ruleset bypass actor appears in the REST API's values but not on the ruleset settings page.
- Not a docs question: what the data repository's ruleset requires besides a pull request and merge commits (approving reviews, status checks). If it requires an approval, an in-app accept needs one too.

## Notes

Open questions for the operator, each answerable in a line:

1. Approach A in stages, starting with sign-in to read: yes or no?
2. Who may read the waiting list: anyone with `read` on the data repository, or `triage` and up?
3. Reject: `write` and up, or `triage` and up as GitHub allows for closing?
4. Do you want Accept and Reject in the app at all (stage 3), or is GitHub the place to decide?
5. Who registers and owns the GitHub App: the Code for Philly organization, and who installs it on the data repository?
6. Does the data repository's ruleset require approving reviews or status checks on `main`?
7. Keep SSH and the deploy key, or move git to HTTPS with the app (stage 4)?
8. Should a signed-in person's suggestion ever carry their GitHub identity (opt-in), or stay anonymous always?
9. Sessions lost on a pod restart (memory) acceptable, or keep them on the volume?
10. Add a `PHLASK_PUBLIC_URL` setting for the callback URL?
11. Will the static site ever need identity, or does it stay a no-server preview?

## Follow-ups

- Tracked as: open questions above; this file becomes the chosen approach's plan.

[iat]: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app
[iat-auth]: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation
[uat]: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app
[obo]: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-with-a-github-app-on-behalf-of-a-user
[perm]: https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps
[collab]: https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user
[repos]: https://docs.github.com/en/rest/repos/repos#get-a-repository
[pulls]: https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request
[rules-ui]: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository
[rules-api]: https://docs.github.com/en/rest/repos/rules#create-a-repository-ruleset
[pkce]: https://github.blog/changelog/2025-07-14-pkce-support-for-oauth-and-github-app-authentication/
[diff]: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/differences-between-github-apps-and-oauth-apps
[scopes]: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps
[oauth-auth]: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps
[oauth-bp]: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/best-practices-for-creating-an-oauth-app
[app-bp]: https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app
[authz]: https://docs.github.com/en/apps/using-github-apps/authorizing-github-apps
[callback]: https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-user-authorization-callback-url
[hooks]: https://docs.github.com/en/webhooks/webhook-events-and-payloads
[suspend]: https://docs.github.com/en/apps/maintaining-github-apps/suspending-a-github-app-installation
[coauthor]: https://docs.github.com/en/pull-requests/committing-changes-to-your-project/creating-and-editing-commits/creating-a-commit-with-multiple-authors
[email]: https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address
