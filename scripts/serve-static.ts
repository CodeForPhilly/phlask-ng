// Serves the static site as GitHub Pages would: plain files under a base path.
//
//   bun run preview:static                     dist/ at http://127.0.0.1:4173/phlask-ng/
//   bun run preview:static -- --dir site --base / --port 8080

import { parseArgs } from "node:util";
import { DEFAULT_BASE, normalizeBase } from "../server/static-export.ts";
import { startStaticServer } from "../server/static-server.ts";

const { values } = parseArgs({
  options: {
    dir: { type: "string", default: "dist" },
    base: { type: "string", default: DEFAULT_BASE },
    port: { type: "string", default: "4173" },
  },
});

const server = startStaticServer({
  dir: values.dir,
  base: normalizeBase(values.base),
  port: Number(values.port),
});
console.error(`Serving ${values.dir} at ${server.url} (Ctrl-C to stop)`);
