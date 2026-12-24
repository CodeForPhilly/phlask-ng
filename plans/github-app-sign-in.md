---
status: in-progress
depends: [sign-in-design, pull-request-per-suggestion]
pr: null
specs:
  - specs/behaviors/sign-in.md
  - specs/behaviors/pull-requests.md
  - specs/behaviors/sync.md
  - specs/behaviors/suggestions.md
  - specs/screens/review.md
  - specs/deployment.md
upstream-specs: []
awaits:
  - a pull request, review and merge
  - the GitHub App registered from the manifest and installed on the data repository (a person)
  - a trial against the real GitHub API: sign-in, the role, refresh, and a pull request opened as the app
---

# Plan: GitHub App sign-in, and pull requests as the app (v0.4.0)

## Scope

In: stages 1 and 2 of approach A in [sign-in-design](sign-in-design.md). Sign-in with GitHub through one GitHub App (web flow with `state` and PKCE), server-side sessions in memory behind a `__Host-` cookie, user token refresh, the person's role on the data repository read with their token and cached 5 minutes, the waiting list gated on that role (the loopback `local-maintainer` rule kept), `/auth/me` with opt-in CORS, the review screen's sign-in states; installation tokens for the pull requests in place of the personal token when the app is configured; `/syncz` naming the credential's kind; `PHLASK_PUBLIC_URL`; the app's manifest and how to register it; the base's commented settings and optional Secrets; specs; version 0.4.0.

Out (the next release, designed to slot in): accept and reject in the app as the signed-in person (stage 3: the `GithubActor` "as the person" case, the merge API, Contents permission); git over HTTPS with installation tokens and retiring the deploy key (stage 4). Also out: sessions on the volume, revoking tokens at logout, the `github_app_authorization` webhook, the static site's "signed in as" display, any OIDC provider, a tag.

## Decisions

From the operator, Chris Alfano, 2026-12-23:

- "let's do all of A." This release is stages 1 and 2; stages 3 and 4 are the next.
- Defaults, proposed by GrittyBot and told to him: anyone with `read` or more on the data repository sees the waiting list (`PHLASK_AUTH_REVIEW_ROLE=read`, a setting); a signed-in person's suggestion stays anonymous; suggesting stays open with no sign-in.
- The static site may show the signed-in name and avatar: the server side only, as an opt-in `/auth/me` with CORS for listed origins, documented as same-site only and display-only.
- Later, 2026-12-23: "when this becomes a standalone service in the future, I want to also support google and entra auth (which would have to use the app's identity for github actions) so let's design towards that now where it's not going too far out of the way". So: a provider-neutral identity in the session; three seams (identity provider, role resolver, GitHub actor) with GitHub as the only implementation; `PHLASK_AUTH_<PROVIDER>_*` setting names; a "Later" section in the spec; no OIDC code.

Made here (judgment, each in the spec):

- The design note kept no refresh token; the brief asked for refresh as GitHub documents it, so the refresh token is kept in memory with the session, and a session lasts 24 hours.
- The role is read with the person's own token from the collaborator permission endpoint (`role_name`, falling back to `permission` for a custom role), not with an installation token, so sign-in needs no private key and a non-GitHub identity has its own resolver.
- Both a token file and the app configured is a start refusal, not a precedence rule.
- The installation id is looked up (`GET /repos/{owner}/{repo}/installation`), not a setting, so registering needs one value fewer.
- `gitsheets-api`'s `githubAppToken` helper is not used: it needs the installation id, reads `Date.now()` directly (no clock to inject for the renewal tests), does not narrow the token, and its JWT function is not exported. `server/github-app.ts` follows its conventions (JWT `iat` 60 s back and `exp` 9 minutes ahead, renew 5 minutes before `expires_at`, one mint shared by concurrent calls).
- `request_oauth_on_install` is `false` in the manifest: GitHub's docs do not call it recommended, and it would send the installer to the callback without a `state`.

- **Correction, 2026-12-23 (v0.4.1):** the app needs "Contents: read" as well. This release's specs and manifest said Contents was not needed; on the sandbox, with only Metadata (read) and Pull requests (write), `POST /repos/{owner}/{repo}/pulls` with an installation token was refused with `422 Validation Failed (not all refs are readable)`. The manifest, the mint's narrowing and the specs are corrected in [signed-in-avatar](signed-in-avatar.md). For the app already registered, its owner adds the permission in the app's settings and the organization then accepts it on the installation. The push itself still goes over SSH with the deploy key.

## Implements

- [specs/behaviors/sign-in.md](../specs/behaviors/sign-in.md): all of it.
- [specs/behaviors/pull-requests.md § The token, or the app](../specs/behaviors/pull-requests.md#the-token-or-the-app), the settings, the review link, the new problem and `pullRequestCredential`.
- [specs/behaviors/sync.md § Status](../specs/behaviors/sync.md#status-syncz): `pullRequestCredential`.
- [specs/behaviors/suggestions.md § Who may do what](../specs/behaviors/suggestions.md#who-may-do-what).
- [specs/screens/review.md](../specs/screens/review.md): the sign-in states.
- [specs/deployment.md](../specs/deployment.md): settings, the GitHub App, the Secrets, "Not built".

## Approach

1. **Specs** first.
2. **Settings** in `server/settings.ts`: the pull requests' credential (token file or app), `readServerSettings` for `PHLASK_PUBLIC_URL` and sign-in, each refused when unused or inconsistent.
3. **The app** (`server/github-app.ts`): JWT, installation lookup, narrowed mint, cache with an injectable clock; `PullRequests` takes it as its `token`, and names the credential in its status.
4. **Sign-in core** (`server/sign-in.ts`): the provider and role resolver interfaces, the memory store, cookies, pending logins, the four routes, `/auth/me` and its CORS, the review access check. **GitHub** (`server/github-sign-in.ts`): authorize URL, code exchange, refresh, `/user`, the role.
5. **`authorize`** becomes `makeAuthorize(gate?)`; with no gate it is v0.3.0's rule. The app server routes `/auth/*` to the sign-in when there is one.
6. **`scripts/serve.ts`** reads the secret files, checks the public host is served, and wires it together.
7. **Review screen**: `/auth/me`, the three states, sign in and sign out.
8. **Tests**: the fake GitHub grows the OAuth endpoints, `/user`, the permission endpoint, the installation lookup and mint (JWT verified with a key made in the test); integration tests for sign-in and pull requests as the app; settings refusals; secrets nowhere.
9. **Deploy**: the manifest, the base's commented settings and two optional Secret volumes; README; version 0.4.0.

## Validation

- [x] `bun run lint`, `bun run format:check`, `bun run typecheck` pass.
- [x] `bun run test` passes: 194 tests across 18 files (v0.3.0: 160 across 16), the 160 earlier ones among them. Two earlier expectations changed with the settings' shape: the pull request settings now carry `app: null`.
- [x] `bun run build` and `bun run build:static` pass (the static build on a fresh `PHLASK_DATA_DIR`); the static build holds no `/auth/me` call.
- [x] `kubectl kustomize deploy/kustomize/base` renders the same four objects with nothing new set, the two new Secret volumes optional.
- [ ] `bun scripts/serve.ts` end to end with sign-in on. Not run: the settings take only a github.com upstream, and nothing here may reach GitHub; the parts run together in the integration tests (`startAppServer` with the sign-in, against the fake), and `serve.ts` itself only for its refusals.
- [ ] Against the real GitHub API with the registered app: sign-in, the role, a refresh after 8 hours, a person removed losing the list within 5 minutes, and a pull request opened, commented on and closed as the app.

## Risks / unknowns

- Everything about GitHub here is from its documentation and a fake; see the spec and the design note's "Not confirmed" list. Most likely to differ: what the collaborator permission endpoint answers a user token for a person with no access (taken as `404`), whether a refused refresh answers `200` with an `error` field or a `4xx` (both are taken as refused), and whether the token endpoint takes its parameters in a form body (the docs describe them as query parameters; a body keeps the client secret out of URLs).
- An in-memory session store means a restart signs everyone out.
- `/auth/me` across origins works only same-site; on GitHub Pages it will always say signed out.

## Notes

- **Seams.** `IdentityProvider` (`authorizeUrl`, `finish`, `refresh`), `RoleResolver` (`resolve(session)`), `GithubActor` (`kind`, `token()`), in `server/sign-in.ts` and `server/github-app.ts`. A test proves `authorize` grants the list to a session from a stub provider with a stub resolver and no GitHub credentials.
- **Later: Google and Microsoft Entra sign-in.** Would add an OIDC `IdentityProvider` each, `PHLASK_AUTH_<PROVIDER>_*` settings, and a role resolver that maps identities to roles from configuration. Would not change sessions, cookies, `/auth/me`, `/auth/logout`, `authorize`, or the app. Every GitHub action would be done as the app, with the person named in the text for the audit trail: a known trade against "merged as the person". Not designed: where the mapping lives, group claims.

- **Validation counts** (2026-12-23): 34 new tests. `test/sign-in.integration.test.ts` (15): sign-in off answers as v0.3.0 (the list under the public name the same bytes as from the loopback, `/auth/…` the app's page, no cookie, no CORS); the round trip (authorize URL with `state`, `S256` challenge and the callback; the code exchange's verifier and secret in its body only; both cookies' exact attributes; the return path, and a foreign one sent to `/review`); a wrong, missing or reused `state`, no login cookie, or GitHub's `error` refused with no session; `read` sees the list and the detail, `none` gets the 403 sentence, signed out the 401 hint, the map and accept unchanged; a higher review role; the role cached 5 minutes and then read again (a person dropped loses the list); GitHub down when due (refused with the plain message, kept signed in); refresh after 8 hours, and a refused refresh ending the session; logout's `Origin` check and its cookie clearing; `/auth/me`'s exact fields and its CORS for a listed origin only; the loopback rule with sign-in on; the seam (a stub provider and resolver, no GitHub credentials, sees the list); plain cookies for a loopback http address; eight start refusals of `scripts/serve.ts` that name the setting and print no secret; and no client secret, session secret, token or session id in any log or body. `test/github-app.integration.test.ts` (5): mint, cache, renew 5 minutes before the hour (clock moved by hand), the JWT's claims checked against a key made in the test; one mint for calls at once; a JWT from another key refused with no secret in the error; a 404 mint looks the installation up again; a key that is not RSA PEM refused. `test/pull-requests.integration.test.ts` (+3): opened with an installation token only, narrowed, `/syncz` `github-app`; a refused mint shown as its problem and healed; the token file's path says `token-file`. `test/settings.test.ts` (+6), `test/authorize.test.ts` (+3), `test/deployment.test.ts` (+2): the settings and refusals, the pure waiting-list rule (including a non-GitHub identity), the base and the manifest.

## Follow-ups

- Tracked as: unchecked validation boxes above (the real API trial waits on the app's registration).
