// The two cheap spam checks the suggestion form and the server share. Both are
// weak: they stop scripts that fill the form blindly or post without reading
// the app, and nothing else. See specs/behaviors/suggestions.md § Spam and abuse.

/** Milliseconds since the form opened. Required on every submission. */
export const FORM_AGE_HEADER = "x-phlask-form-age";

/** The hidden box's value, sent only when something filled it. */
export const FORM_TRAP_HEADER = "x-phlask-form-trap";

/** The shortest time from opening the form to sending it. */
export const MIN_FILL_MS = 3000;
