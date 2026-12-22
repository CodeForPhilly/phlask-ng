# Screen: Suggest a place, or an edit

## Route

The map page, `/`, with a query parameter:

- `?suggest=new`: suggest a new place.
- `?place=<path>&suggest=edit`: suggest an edit to the place at `<path>` (such as `water/101`).

The form is a panel over the map, where a place's details otherwise show, so the map stays in view to set the pin. In the static build the parameter opens the note in [behaviors/suggestions.md § The static site](../behaviors/suggestions.md#the-static-site) instead.

## Data Requirements

- The resources contract, bundled with the app ([behaviors/suggestions.md § What the form covers](../behaviors/suggestions.md#what-the-form-covers)).
- For an edit, the place's record as the map loaded it.
- The data API's `POST /v0/submissions`.

## Display Rules

- A heading: "Suggest a place" or "Suggest an edit to <name>".
- A short line saying a maintainer reviews every suggestion before it shows on the map, and that what is sent may become public.
- The fields of [behaviors/suggestions.md § What the form covers](../behaviors/suggestions.md#what-the-form-covers), in this order: type; the pin; name; who can use it; whether it works; the type's details; address, city, state, ZIP code; description; guidelines.
  - Every field has a visible label. A required field's label says "(required)".
  - Type is a set of radio buttons. In an edit it is shown but cannot be changed, with a line saying why.
  - The type's details appear once a type is picked, and change with it. Details of another type are not sent.
- The pin: latitude and longitude as two number boxes, a "Use the middle of the map" button, and a "Use my location" button when the browser has geolocation (it asks the browser, which asks the person). While the form is open, a click or tap on the map moves the pin there, and a marker shows the pin; the marker can be dragged.
- After a failed check (the app's or the API's):
  - Each field with a problem is marked invalid and shows its message under it, tied to it for screen readers.
  - A box at the top, announced as an alert and focused, lists every problem, each a link to its field. Problems with no field of the form are listed there only, with the API's message.
- While sending: the send button says "Sending…" and is disabled.
- After a new submission: "Thanks. A maintainer will review your suggestion before it appears on the map.", the submission's id, and buttons to suggest another place and to close. For a correction, the same, saying the change will appear once reviewed.
- If the API answered `200` with no submission (nothing would change): "That place already has those details. Nothing was sent for review."
- If the API refused for another reason, the reason in plain words in the top box, the form kept as it was so the person can try again:
  - `403 not_authorized` from the spam checks: the API's message.
  - `403 sheet_not_writable`: "This data does not take suggestions."
  - A network failure or a `5xx`: "Your suggestion could not be sent. Check your connection and try again."

## Actions

- **Send**: checks the form; when it passes, waits out the fill time and sends the submission. A second press while sending does nothing. Sending again after a failure uses the same idempotency key.
- **Cancel** or the close button: closes the form and goes back to the map (to the place's details, for an edit). What was typed is dropped. Escape does not close the form, so a key pressed to dismiss a phone's keyboard or a browser's suggestions never throws away what was typed.
- **Editing a field** that has a problem takes its problem out of the list at the top and from under the field; the rest stay until the next send.
- **Map click**: sets the pin.
- **Suggest another place** (after sending): a fresh, empty form with a new idempotency key and id.

## Navigation

- From the map: "Suggest a place" (a button on the map) opens `?suggest=new`.
- From a place's details: "Suggest an edit" opens `?place=<path>&suggest=edit`.
- Closing returns to `/` (or `/?place=<path>`), keeping the map's filters.

## Principles

**Inherited:**

- [The data repository is the authority](../behaviors/suggestions.md#principles): the form shows the API's issues even after its own check passed.

**Local:**

- **Phone first.** The live PHLASK app is used on phones: every control is at least 44 pixels high, the panel scrolls on its own, and the map above it stays usable for the pin.
- **Nothing needs a mouse.** The pin can be set by typing numbers, by moving the map with the keyboard and choosing "Use the middle of the map", or from the device's location.
