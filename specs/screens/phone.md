# Screen rule: Phone size

## Route

Every screen of the app server's build: the map (`/`, a place's details and the suggestion form over it), the review screens (`/review`, `/review/<id>`), and the account control on each ([account.md](account.md)). The static site's screens are the same components and follow the same rule.

## Data Requirements

None of its own.

## Display Rules

The people the map is for mostly use it on a phone. At 390 by 844 and at 360 by 640 CSS pixels, a touch screen, with sign-in off and on (signed out and signed in), every screen:

- **Does not scroll sideways.** The page is no wider than the screen. A table inside a screen does not scroll sideways either: a long value with no spaces (an address, a link) breaks anywhere rather than widen its column.
- **Keeps its fixed controls apart.** On the map, the filters (top left), the map's zoom, compass and location buttons (top right), the corner column (bottom right: "Suggest a place", "Review suggestions", the account control), the data stamp (bottom left) and the map's credits do not cover one another. On a narrow screen the account control's name is cut at about 6 rem (12 rem from 640 pixels up), with the whole name as its `title`, so the corner column clears the data stamp.
- **Has tap targets of 44 pixels at least,** in both directions, for every link and button that is not a link inside a sentence: the filters' summary, "Review suggestions", the review screens' back links, and, on a touch screen (`pointer: coarse`), the map's zoom, compass and location buttons, which MapLibre draws at 29 pixels.
- **Cuts no text off,** except where a spec says it is cut with an ellipsis and its `title` holds it whole.

**Not met, and why** (each is the map library's or the basemap's, not the app's):

- The map's credits ("OpenFreeMap © OpenMapTiles Data from OpenStreetMap") are links inside a line of text, 14 pixels tall, and the button that folds them is 24 pixels: drawn by MapLibre, and the credit must stay legible and present.

## Actions

None of its own.

## Accessibility

The same controls, in the same order, as on a wide screen; nothing is hidden on a phone that a wide screen shows, except the filters, which start folded below 640 pixels (as before).

## Principles

**Local:**

- **Checked by measuring, not by pictures.** A browser test opens every screen at both sizes and measures the page's width, the fixed controls' boxes, each control's size and each clipped element. A screenshot is kept for a person to look at; nothing is compared pixel by pixel.
- **The smallest change that fixes it.** A size or a wrap rule in the stylesheet, not a layout of its own for phones.
