# Screen part: Suggestions waiting, on the map

## Route

The map (`/`), on the app server's build, for whoever may read the waiting list ([behaviors/pending.md § Who sees it](../behaviors/pending.md#who-sees-it)). `?pending=1` turns the filter on, as `?hide=` and `?closed=1` set the others, so a view can be shared. For anyone else, and on the static site, none of this shows and `?pending=1` does nothing.

## Data Requirements

- `GET /api/v0/submissions?include=changes`, through `loadPending` ([behaviors/pending.md § The client](../behaviors/pending.md#the-client)): on load and when the filter is turned on.
- `GET /api/v0/submissions/{id}` for each suggestion on the place whose panel opens, when it opens: `changes[].before` and `after` for the diff, `check.conflicts` for the conflict mark, `pullRequest` for its link.
- `GET /api/v0/sheets/resources/records/{path}?ref=<the submission's ref>` for each suggested new place, while the filter is on, once for each head commit, at most 4 at a time ([behaviors/pending.md § Suggested new places](../behaviors/pending.md#suggested-new-places)): its `longitude` and `latitude` for the pin.

A suggestion is **on a place** when one of its changes is on the `resources` sheet at that place's path. A change that adds a record at a path no place has is a **suggested new place**. A suggestion whose changes could not be read (`changes: null`) is **unreadable**: it is on no place and is no suggested new place.

## Display Rules

### The mark (filter off)

A place with at least one suggestion on it has a dark ring drawn around its pin, outside the white edge. The ring is a shape, not a colour: it reads on every type's colour and in grey. Its text alternative: the map's label says "Places with a ring have suggestions waiting.", the filter's own line says the same, and the place's panel says how many are waiting. Clusters carry no mark. Suggested new places do not show.

### The filter

In the map's filters (the box at the top left), under "Include closed or not working", for those who see suggestions only:

- A checkbox, **Pending suggestions**, with the number of suggestions waiting that change places (each suggestion once, wherever it is; an unreadable suggestion counts too), and a line under it: "Places with a ring have suggestions waiting."
- **Unreadable suggestions:** when there are any, one quiet line under that one, filter on or off: "1 suggestion could not be read; see the review list" ("2 suggestions could not be read; …" for more), where "the review list" is a link to `/review`. It is plain text, not an alert. Nothing else about them shows on the map: no ring, no pin.
- **On:** only places with at least one suggestion on them show, *and* only those the other filters let through (types shown, closed places only with "Include closed"): the filters combine as AND. Suggested new places show too, each as its own pin (below), by the same type filter, once its point has been read; one whose point cannot be read does not show. The box's summary counts what shows ("3 places shown", suggested new places included).
- **On, with nothing to show:** "No suggestions waiting" under the checkbox when there are none at all; when there are some but the other filters hide them all, "No suggestions waiting among the places shown".
- Past 5,000 suggestions, the count reads "5,000+" and the line says "Showing the first 5,000."
- Turning it on reads the list again.

### A suggested new place (filter on)

A pin of its own kind at the suggested point, read from the suggested record while the filter is on: a white disc with a thick edge in the type's colour and a "+" in it, where a real place is a solid disc with the type's letter, so it is told apart by shape and mark, not colour. Tapping it opens a panel (`?place=<its path>` opens the same panel, with the filter on or off; it needs no point):

- Heading: the suggested name, or "Suggested <type>" with none; under it "Suggested new <type> · not on the map yet".
- One block for the suggestion, as below, every field shown as new (no "before").

### In a place's panel

Under the place's own details, a section **Suggestions waiting (n)**, one block per suggestion on the place, oldest first. Each block:

- When it was sent ("Sent Dec 24, 2026, 3:04 PM").
- A diff: for each field that differs, its label, the value before and the value after ("none" for no value), as in the review detail's table but only for **fields the panel shows anyone**: name, whether it works, address, city, state, ZIP code, description, guidelines, hours, who can use it, the type's details, who lists it, and the pin's latitude and longitude (the pin is on the map). Fields the app sets (id, dates, version, source, verification) and any other field are left out; when the suggestion changes one of those, a line says "It also changes fields not shown here." Unchanged fields are left out.
- A value longer than 120 characters is cut there with "…"; the whole value is on the suggestion page.
- When the data API's check finds conflicts: a mark, "Conflicts with a change accepted since it was sent", in text (not colour alone).
- A link **See the whole suggestion** to `/review/<id>`, and, when the server knows it, **Pull request #<n>** to its address (`https://` only).
- No Accept or Reject here: those stay on the suggestion page, as they are.
- While loading: "Loading the suggestions…". A detail that fails to load: "This suggestion could not be loaded." with its link still there (the suggestion page may say why).

A place with no suggestion shows no section and makes no call.

### Phone size

At 390 pixels wide ([phone.md](phone.md)): the diff is a list, not a table (label, then before and after on their own lines), so nothing scrolls sideways; long values break anywhere; the links are 44 pixels tall; the checkbox's row is 44 pixels tall.

## Actions

- **The checkbox**: toggles `?pending=1`, and reads the list again when turned on, then the points of suggested new places not read yet.
- **See the review list** (under the filter, when some suggestions are unreadable): a link to `/review`.
- **A suggested new place's pin**: opens its panel (`?place=<path>`).
- **See the whole suggestion**, **Pull request #n**: links.

## Accessibility

- The checkbox is a real labelled checkbox; its count is part of its label.
- The panel's section is a heading and a list; the conflict mark and "new" are words.
- The suggested pin is drawn on the map's canvas like every pin; its text alternative is the panel it opens and the map's label ("Pins with a plus are suggested new places." while the filter is on).

## Principles

**Local:**

- **Only for those who may already read the list.** The marks, the filter and the panel's section are a view of the waiting list, never more.
- **The panel is a preview.** The decision is made on the suggestion page or on GitHub.
