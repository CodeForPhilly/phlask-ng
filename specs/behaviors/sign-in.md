# Behavior: Sign-in, and the GitHub App

## Rule

With `PHLASK_AUTH_PROVIDERS=github`, a person signs in to the app server with their GitHub account, through one GitHub App owned by the organization and installed on the data repository alone. The server reads the person's role on the data repository and lets anyone with at least `PHLASK_AUTH_REVIEW_ROLE` (default `read`) see the waiting list (`/review`). Suggesting stays open to everyone, with no sign-in, and a signed-in person's suggestion stays anonymous.

When the same GitHub App's id and private key are set, the server opens each suggestion's pull request as the app, with an installation token, instead of with the personal token file ([pull-requests.md § The token](pull-requests.md#the-token-or-the-app)).

Both are off by default. With sign-in off, every route answers exactly as v0.3.0 did: the waiting list is open to anyone, no cookie is set, and `/auth/…` paths are served the app's page like any other unknown path.

The server decides all access. What it tells a browser about who is signed in (`/auth/me`) is for display only.

This is stages 1 and 2 of approach A in [plans/sign-in-design.md](../../plans/sign-in-design.md). Accepting and rejecting in the app as the signed-in person (stage 3), and git over HTTPS with the app (stage 4), are the next release; nothing here changes who may accept or reject.

## Applies To

- The app server (`bun run start`, the image, the Kubernetes base): [`server/sign-in.ts`](../../server/sign-in.ts) (sessions, routes, the role check), [`server/github-sign-in.ts`](../../server/github-sign-in.ts) (the GitHub provider and role resolver), [`server/github-app.ts`](../../server/github-app.ts) (installation tokens), [`server/authorize.ts`](../../server/authorize.ts), [`server/settings.ts`](../../server/settings.ts), [`scripts/serve.ts`](../../scripts/serve.ts).
- The review screens ([screens/review.md](../screens/review.md)), and who is signed in at the end of every screen's header ([screens/account.md](../screens/account.md)), in the app server's build.
- Not the dev server or `vite preview`: they never sign anyone in, and their rule is v0.3.0's. Not the static site.

## Details

### Settings

| Setting | Values | Default |
| --- | --- | --- |
| `PHLASK_AUTH_PROVIDERS` | Sign-in providers, comma-separated. Only `github` exists | unset: sign-in off |
| `PHLASK_AUTH_GITHUB_CLIENT_ID` | The GitHub App's client id (not secret) | unset |
| `PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE` | Path to a file holding the app's client secret | unset |
| `PHLASK_AUTH_GITHUB_WEB` | GitHub's web address, where people authorize the app (for a test double) | `https://github.com` |
| `PHLASK_AUTH_SESSION_SECRET_FILE` | Path to a file holding at least 32 random characters | unset |
| `PHLASK_AUTH_REVIEW_ROLE` | The least role on the data repository that sees the waiting list: `read`, `triage`, `write`, `maintain` or `admin` | `read` |
| `PHLASK_AUTH_ME_ORIGINS` | Origins (`https://host[:port]`) allowed to read `/auth/me` from a browser, comma-separated | none |
| `PHLASK_PUBLIC_URL` | The server's public base URL, `https://host[:port]` with no path | unset |
| `PHLASK_GITHUB_APP_ID` | The GitHub App's id (not secret), for opening pull requests as the app | unset |
| `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE` | Path to the app's private key (PEM) | unset |
| `PHLASK_DATA_GITHUB_API` | GitHub's REST API, now used by sign-in as well as pull requests | `https://api.github.com` |

**Why these names.** `PHLASK_AUTH_*` is sign-in; `PHLASK_AUTH_<PROVIDER>_*` is one provider's settings, so a second provider is a new name in `PHLASK_AUTH_PROVIDERS` and its own prefix, with nothing renamed. `PHLASK_GITHUB_APP_*` is the app acting as itself on GitHub, which every provider would share (see [Later: Google and Microsoft Entra sign-in](#later-google-and-microsoft-entra-sign-in)). The client id and secret are the same app's, but they serve sign-in only, so they sit with the provider.

The server refuses to start, with a message that names the setting (and a file's path, never its contents), when:

- `PHLASK_AUTH_PROVIDERS` names anything but `github`.
- Sign-in is on without `PHLASK_AUTH_GITHUB_CLIENT_ID`, `PHLASK_AUTH_GITHUB_CLIENT_SECRET_FILE`, `PHLASK_AUTH_SESSION_SECRET_FILE` or `PHLASK_PUBLIC_URL`.
- Sign-in is on and `PHLASK_DATA_UPSTREAM` is not a repository on github.com (there is no repository to read a role on).
- Any `PHLASK_AUTH_*` setting is set while sign-in is off, or a `PHLASK_AUTH_GITHUB_*` one without `github` in the list: it would not be used.
- `PHLASK_AUTH_REVIEW_ROLE` is not one of the five roles.
- `PHLASK_AUTH_ME_ORIGINS` holds anything but `https://` origins (`http://` to a loopback host only), with no path, query or fragment.
- `PHLASK_PUBLIC_URL` is not `https://` (`http://` only to a loopback host, for a contributor's machine and tests), or has a user, password, path, query or fragment.
- Sign-in is on and `PHLASK_PUBLIC_URL`'s host is neither a loopback name nor in `PHLASK_ALLOWED_HOSTS`: GitHub's redirect back would be refused.
- `PHLASK_AUTH_GITHUB_WEB` or `PHLASK_DATA_GITHUB_API` is not `https://` (`http://` to loopback only), or carries a user, password, query or fragment. `PHLASK_DATA_GITHUB_API` set with neither pull requests nor GitHub sign-in on.
- Only one of `PHLASK_GITHUB_APP_ID` and `PHLASK_GITHUB_APP_PRIVATE_KEY_FILE` is set; either is set while pull requests are off; the app id is not a number.
- Pull requests are on with both the app and `PHLASK_DATA_GITHUB_TOKEN_FILE`: the server would have two credentials and has to pick one, so it picks neither. Unset the token file once the app is installed.
- A secret file (client secret, session secret, private key) cannot be read or is empty; the session secret is shorter than 32 characters; the private key is not a PEM private key.

`PHLASK_PUBLIC_URL` is also the review link in a pull request's body. With it unset, the first `PHLASK_ALLOWED_HOSTS` name over `https://` stands in, as in v0.3.0.

**Secrets are files**, like the token and the deploy key: on a cluster, a Secret mounted as a file. The client secret, the session secret and the private key are read once at start. They are never logged, never in `/syncz`, `/auth/me`, an error's body or a thrown error's message.

### Routes

All are outside `/api`, behind the host check, and exist only with sign-in on.

| Route | Does |
| --- | --- |
| `GET /auth/github/login` | Starts sign-in: makes a `state` and a PKCE verifier, keeps them on the server under a short-lived cookie, and redirects to GitHub. Takes `?return=/review` or `/review/<id>`; anything else returns to `/review` |
| `GET /auth/github/callback` | GitHub's redirect back, with `code` and `state` |
| `POST /auth/logout` | Ends the session; needs an `Origin` that is the server's own |
| `GET /auth/me` | Who is signed in, for display |

Routes are scoped by provider where the provider matters (`/auth/<provider>/…`), and provider-neutral where it does not.

### Signing in

1. `GET /auth/github/login`: the server draws a random `state` and a PKCE verifier (32 random bytes each, base64url), keeps them with the return path for 10 minutes, under the hash of a random id the browser holds in the cookie `__Host-phlask-login` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, `Max-Age=600`). It redirects (`302`) to `<PHLASK_AUTH_GITHUB_WEB>/login/oauth/authorize` with `client_id`, `redirect_uri` (`<PHLASK_PUBLIC_URL>/auth/github/callback`), `state`, `code_challenge` (the verifier's SHA-256, base64url) and `code_challenge_method=S256`. At most 1,000 logins wait at once; the oldest are dropped first.
2. The person authorizes the app on GitHub, which redirects to the callback with `code` and `state`.
3. `GET /auth/github/callback`: the waiting login is taken once (a second use finds nothing). It is refused, with `400` and a plain page linking back to `/review`, when the cookie is missing, the login is unknown or older than 10 minutes, `state` is missing or differs, or GitHub sent an `error`. The login cookie is cleared either way.
4. The server exchanges the code: `POST <PHLASK_AUTH_GITHUB_WEB>/login/oauth/access_token`, `Accept: application/json`, with `client_id`, `client_secret`, `code`, `redirect_uri` and `code_verifier` in a form body (never in a URL). It gets a user access token, and when the app's tokens expire, `expires_in` and a refresh token.
5. `GET <API>/user` with that token: the person's id, login, name and avatar.
6. The role ([below](#the-role)), with that token.
7. A new session; any session the browser had is ended first. The session cookie is set and the browser is redirected (`303`) to the return path.

Failure at steps 4 to 6 answers `400` (refused by GitHub) or `502` (GitHub could not be reached), with a plain page and no session.

### Sessions

- **The cookie** `__Host-phlask-session` holds a random id (32 bytes, base64url) and nothing else: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, `Max-Age` of the session's lifetime. When `PHLASK_PUBLIC_URL` is `http://` on a loopback host (a contributor's machine, the tests), the cookies are named `phlask-session` and `phlask-login` and are not `Secure`, because browsers refuse `__Host-` and `Secure` cookies from an `http://` page other than localhost.
- **The session lives on the server**, kept under an HMAC-SHA256 of the id with the session secret, so the store never holds a usable cookie value. It holds the person's identity (below), their role and when it was read, when it started and ends, and the provider's own credentials, which only the provider's module reads.
- **Identity is provider-neutral:** `{ provider: "github", subject: <GitHub's numeric user id>, login, displayName, avatarUrl }`. Nothing outside the GitHub provider reads a GitHub-specific field.
- **A session lasts 24 hours** from sign-in, then the person signs in again.
- **Kept in memory.** A restart of the server (a new pod, a deploy, a crash) ends every session: each person sees the sign-in button again and signs in again (GitHub usually returns them at once, since they authorized the app already). Nothing else is lost. The store is one interface (`get`, `set`, `delete`), so a store on the volume can replace it without touching anything else.
- **Logout** (`POST /auth/logout`) needs an `Origin` header equal to `PHLASK_PUBLIC_URL`'s origin, or to the request's own `Host` when that is a loopback name; anything else is `403` and ends nothing. It deletes the session, clears the cookie and redirects (`303`) to `/review`. The server forgets the person's tokens; it does not call GitHub to revoke them (they expire within 8 hours).
- **CSRF.** The only state-changing route is logout, a `POST` with the `Origin` check. Login is a `GET` that only starts a flow; a forged callback is refused by `state`. Cookies are `SameSite=Lax`, and nothing sends CORS headers but `/auth/me` to its listed origins.

### The user's token

GitHub's user access tokens expire after 8 hours, and come with a refresh token that lasts 6 months, when the app's "Expire user authorization tokens" option is on (GitHub recommends it, and from 2027-01-05 new apps have no other kind).

- The server keeps the access token, the refresh token and both expiry times in the session, in memory, never on disk or in a log.
- Before a call with the token, if it expires within 5 minutes, the server refreshes it: `POST …/login/oauth/access_token` with `client_id`, `client_secret`, `grant_type=refresh_token` and `refresh_token`. The answer replaces both tokens (GitHub retires the old pair on use).
- A call answered `401` is refreshed and tried once more.
- A refresh GitHub refuses (an `error` field, or a `4xx`) ends the session: the person is signed out and sees the sign-in button. One that cannot reach GitHub leaves the session, and counts as the role being unavailable (below).
- A token with no expiry (the app's option off) is used until the session ends.

### The role

The person's role on the data repository (`owner/repo` from `PHLASK_DATA_UPSTREAM`) is one of `none`, `read`, `triage`, `write`, `maintain`, `admin`, in that order.

- **GitHub's resolver** calls `GET <API>/repos/<owner>/<repo>/collaborators/<login>/permission` with the person's own token. The role is `role_name` when it is one of the five built-in roles, otherwise (a custom role) `permission` (`admin`, `write`, `read`, or `none`). `404` or `403` is `none`: the person cannot see the repository. `401` is the token refused (above).
- It is read at sign-in, and read again when the cached one is older than 5 minutes, at the next request that needs it.
- When it cannot be read again (GitHub down), the request is refused with `403` and "Your access to the data repository could not be checked just now. Try again in a minute."; the session stays, and the cached role is not used past its 5 minutes.
- So a person removed from the repository can read the list for up to 5 minutes more.

### Who may see the waiting list

The waiting list is `GET /api/v0/submissions` (with `include=changes` too, the map's request) and `GET /api/v0/submissions/{id}` (the `/review` screens' data), and every read by `ref` at what the bound branch has not reached: a submission's branch by any name, its head commit by id, the records list, one record, an attachment, the sheets list and `GET /api/v0/refs/{ref}` at it ([pending.md § What a read by ref shows](pending.md#what-a-read-by-ref-shows)). With sign-in on, `authorize` asks the sign-in for the request's access, and decides on the role alone, never on whether a GitHub token is present:

| The request | Answer |
| --- | --- |
| From the server's own loopback (`isLocalRequest`) | Allowed, as `local-maintainer`, as before |
| No session (or an ended one) | `401`, "Sign in to see the suggestions waiting for review." |
| A session whose role is below `PHLASK_AUTH_REVIEW_ROLE` | `403`, "You need access to the data repository to review suggestions." |
| A session whose role could not be read again | `403`, the message above |
| A session whose role meets it | Allowed, as the person `<provider>-<subject>` (such as `github-1234`) |
| A read with no `ref`, or at the bound branch or a commit it contains | Allowed, as `anonymous`, for anyone: the map's data, unchanged |

Everything else is unchanged: the map's data is open, suggesting is open with the spam checks, and accept, reject and direct writes need the server's loopback ([suggestions.md § Who may do what](suggestions.md#who-may-do-what)). A signed-in person's suggestion is made as `anonymous`, exactly as anyone else's: nothing of the person (login, name, avatar, `github-<id>`) is in its commit, its branch or what the API answers about it.

### `/auth/me`

`GET /auth/me` answers, `cache-control: no-store`:

```json
{
  "signedIn": true,
  "provider": "github",
  "login": "invented-person",
  "name": "Invented Person",
  "avatarUrl": "https://avatars.example/u/1234",
  "role": "write",
  "providers": [{ "id": "github", "loginPath": "/auth/github/login" }]
}
```

Signed out, `signedIn` is `false` and `provider`, `login`, `name`, `avatarUrl` and `role` are `null`. It holds nothing secret: no token, no session id, no subject beyond what GitHub shows publicly, no setting. It re-reads the role when it is due, as a list request does.

**Cross-origin, opt-in, display only.** It sends no CORS headers unless the request's `Origin` is one of `PHLASK_AUTH_ME_ORIGINS`. For a listed origin it sends `Access-Control-Allow-Origin: <that origin>`, `Access-Control-Allow-Credentials: true` and `Vary: Origin`, and answers `OPTIONS` with `204` allowing `GET`. So a page on another origin of the same site (the static site on `www.example.org` reading a server on `review.example.org`) can show "signed in as". It works only when the two are **same-site** (share a registrable domain): the session cookie is `SameSite=Lax`, and browsers increasingly block third-party cookies anyway, so a page on `codeforphilly.github.io` would always see `signedIn: false`. It grants nothing: the list, and every decision, is the server's, on the server's own origin.

The app server's own build reads it once per page load and shows the signed-in person's avatar and name, or a Sign in link, at the end of every screen's header ([screens/account.md](../screens/account.md)), to that person only, in their own browser. The static site does not call it: its build holds no such control, and the cross-origin display is not built.

### Seams for other providers

Three small interfaces, each with GitHub as the only implementation:

1. **Identity provider** (`IdentityProvider` in `server/sign-in.ts`): `authorizeUrl` (start), `finish` (the callback: code to identity and credentials), `refresh` (fresh credentials, or the session ends). Revoking is not in this release.
2. **Role resolver** (`RoleResolver`): a session to a role on the data repository. GitHub's asks GitHub. `authorize` reads only the resolved role.
3. **The GitHub actor for writes** (`GithubActor` in `server/github-app.ts`): who a GitHub call acts as. "As the app" is an installation token; "as a token file" is v0.3.0's personal token; "as the person" (a GitHub user token, possible only when the session's provider is GitHub) is the next release's accept and reject. In this release every pull request is opened as the app or with the token file.

### Later: Google and Microsoft Entra sign-in

When the server becomes a standalone service, Google and Microsoft Entra sign-in may be added. What that would add: an OpenID Connect provider for each (behind `IdentityProvider`, with its own `PHLASK_AUTH_<PROVIDER>_*` settings and callback `/auth/<provider>/callback`), and a role resolver that maps an identity to a role from configuration, since Google and Entra know nothing of the data repository.

What would not change: sessions, the cookies, `/auth/me` and `/auth/logout`, `authorize`'s rule (it reads the role), and the GitHub App.

**With a provider that is not GitHub, every GitHub action is done as the app** (installation token): opening pull requests as now, and accepting and rejecting when stage 3 is built. The person's identity would then be recorded in the pull request's comment or the merge commit's message for the audit trail. That is a known trade against "merged as the person", which only a GitHub sign-in can give: GitHub would show the app's bot account as having merged, and the person only in the text.

Not designed yet: where the role mapping lives (a setting, a file, a sheet in the data repository), whether group claims (Google Groups, Entra groups) drive it, and how a person's name is written into GitHub without publishing their email.

## Principles

**Local:**

- **The server decides.** Every rule is on the server and reads the role; the browser is told who is signed in for display only.
- **Off is v0.3.0.** With no sign-in setting, nothing answers differently.
- **One app, least permission.** The app asks for Metadata (read), Contents (read) and Pull requests (read and write), nothing more, and is installed on the data repository alone. Contents (read) is there because GitHub will not open a pull request for a token that cannot read its head and base branches (found on the sandbox on 2026-12-23, [deployment.md § The GitHub App](../deployment.md#the-github-app)); it does not let the app push: git still goes over SSH with the deploy key.
- **Nothing secret leaves the server.** Not in a log, a status, a page, an error or a URL.
