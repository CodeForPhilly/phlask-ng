/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** A short name for the data the dev server serves ("sample data", "phlask-data"); empty in a build. */
  readonly VITE_PHLASK_DATA_SOURCE: string;
}
