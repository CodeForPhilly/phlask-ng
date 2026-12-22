// App-wide settings that the browser code and vite.config.ts share.

/** Where the data API is mounted, in the dev server and in the app server (`bun run start`). */
export const API_PREFIX = "/api";

/**
 * The data API's address: `API_PREFIX` on this origin, or on the origin in
 * `VITE_API_ORIGIN` when the app was built with one (`https://data.example.org`).
 * The API sends no CORS headers, so another origin needs a server in front of
 * it that adds them; serving the app and the API from one origin needs nothing.
 */
export function apiBaseUrl(origin: string | undefined = import.meta.env.VITE_API_ORIGIN): string {
  return `${(origin ?? "").replace(/\/+$/u, "")}${API_PREFIX}`;
}
