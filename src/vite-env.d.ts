/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the data comes from: the dev server's API, or the static site's files. Set by vite.config.ts from the build mode. */
  readonly VITE_DATA_MODE: "api" | "static";
  /** A short name for the data the dev server serves ("sample data", "phlask-data"); empty in a build. */
  readonly VITE_PHLASK_DATA_SOURCE: string;
  /** Another origin for the data API, set in the environment when building in `api` mode; unset, the app's own. See src/lib/config.ts. */
  readonly VITE_API_ORIGIN?: string;
}
