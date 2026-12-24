# Screen part: Who is signed in

## Route

Every screen of the app server's build: the map (`/`, and the suggestion form on it) and the review screens (`/review`, `/review/<id>`). Not the dev server's or `vite preview`'s pages in practice (they answer `/auth/me` with the app's page, so sign-in is taken to be off), and never the static site, whose build holds none of it.

## Data Requirements

From the server, outside the API: `GET /auth/me` ([behaviors/sign-in.md § /auth/me](../behaviors/sign-in.md#authme)), same origin, with the browser's cookies.

- **Once per page load.** The first screen that needs it asks; every other part of the page (the review screens' access explanation) reads the same answer. A navigation inside the app does not ask again; a full load (after signing in or out, a reload) does. There is no polling.
- **Sign-in off.** When the answer is not JSON (the server answers the path with the app's page), is not `200`, has no `providers`, or cannot be read, sign-in is taken to be off.
- The static build makes no `/auth/me` call: the control is left out of it at build time, as the suggestion form is.

## Display Rules

The control sits at the end of the screen's header:

- **The review screens:** a header row above the heading, with the back link at its start and the control at its end.
- **The map,** which has no header: its navigation corner (bottom right, with "Suggest a place" and "Review suggestions"), last in that column. It shows when the corner does (not while the form is open).

What it shows:

| State | The control |
| --- | --- |
| Sign-in off | Nothing. No element, no space, no request beyond the one `/auth/me` |
| Signed out | A quiet **Sign in** link (small, underlined text, no button styling), to the provider's `loginPath` with `return` set to the current in-app path when the server's return rule allows it (`/review` or `/review/<id>`), otherwise `/review`. With more than one provider, one link each, "Sign in with <provider>" |
| Signed in | A small round avatar, the person's name (their login when they have no name), and a **Sign out** button |
| Signed in, without access to the data repository | The same as signed in. The review screen explains the refusal in its own body ([review.md § Signing in](review.md#signing-in)) |

**The avatar:**

- `avatarUrl` from `/auth/me`, as an `<img>` 24 pixels square, round, `loading="lazy"`, `referrerpolicy="no-referrer"`, `decoding="async"`.
- The name is always shown beside it, so the image is decorative: `alt=""`.
- When `avatarUrl` is missing or not an `http(s)` address, or the image fails to load, a round fallback of the same size shows instead: the first letter of the name (or login) on a muted background, hidden from screen readers (the name beside it is read).
- GitHub's avatars come from `avatars.githubusercontent.com`. The app server sends no Content-Security-Policy, so nothing has to allow that host ([deployment.md § Headers](../deployment.md#headers)).

**Sign out** is a form that posts to `/auth/logout`, as on the review screen before. Its button reads "Sign out"; the control as a whole is a group labelled "Your account", so a screen reader announces the name with it.

**Long names** are cut with an ellipsis at about 12 rem, and at about 6 rem below 640 pixels wide, so the map's corner column clears the data stamp on a phone ([phone.md](phone.md)); the whole name is the element's `title`.

## Actions

- **Sign in**: a plain link; the server redirects to GitHub and back to `return`.
- **Sign out**: posts the form; the server ends the session and redirects to `/review`.

## Accessibility

- Real links and buttons, in the page's normal tab order: on the review screens, the back link, then the control, then the heading's content; on the map, after "Review suggestions". No menu, no pop-up, nothing that takes or traps focus.
- The Sign out button and the Sign in link are at least 44 pixels tall (their hit area), like the screens' other controls, while the text stays small.

## Principles

**Local:**

- **Only to the person themself.** The name and avatar are what the server says about the browser's own session; nothing about who is signed in is shown to anyone else, stored with a suggestion, or sent anywhere but the person's own page. A signed-in person's suggestion stays anonymous ([behaviors/sign-in.md § Who may see the waiting list](../behaviors/sign-in.md#who-may-see-the-waiting-list)).
- **Display only.** The control decides nothing; the server decides every access.
- **Off is invisible.** With sign-in off the app looks exactly as it did in v0.3.0.
