import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type PluginOption, defineConfig, loadEnv } from "vite";
import { authorize, beforeWrite } from "./server/authorize.ts";
import { DataRepoError, ensureDataRepo, takesSuggestions } from "./server/data-repo.ts";
import { SettingsError, describeUpstream, readDataSettings } from "./server/settings.ts";
import { API_PREFIX } from "./src/lib/config.ts";

const projectRoot = process.cwd();

export default defineConfig(async ({ command, mode }) => {
  const plugins: PluginOption[] = [react(), tailwindcss()];
  let dataSource = "";

  // `--mode static` builds the app for the static site: it reads the data files
  // the static export writes (scripts/export-static.ts) instead of the API.
  const dataMode = mode === "static" ? "static" : "api";

  // `vite` and `vite preview` serve the data API; `vite build` needs no data.
  if (command === "serve" && dataMode === "api") {
    try {
      const settings = readDataSettings(loadEnv(mode, projectRoot, "PHLASK_"), projectRoot);
      const repo = await ensureDataRepo(settings, (line) => console.error(line));
      dataSource = describeUpstream(settings);
      console.error(
        `Data: ${dataSource}, branch ${repo.ref} at ${repo.commit.slice(0, 7)} (${path.relative(projectRoot, repo.gitDir)})`,
      );
      if (settings.sync !== null) {
        console.error(
          "PHLASK_DATA_SYNC is on, but the dev server never pushes or fetches: sync is the app server's " +
            "(bun run start). Suggestions here stay in this checkout's data clone.",
        );
      }
      if (repo.sample) {
        console.error(
          "Using invented sample records. Set PHLASK_DATA_UPSTREAM in .env to use real data.",
        );
      }
      if (!(await takesSuggestions(repo))) {
        console.error(
          "This data takes no suggestions: its resources sheet has no [gitsheet.submissions] table.\n" +
            "With the sample data, delete .data and start again to rebuild it " +
            "(README: Suggesting and reviewing changes).",
        );
      }
      // Loaded only here, so a build (static or not) never loads the API server.
      const { gitsheetsApiVite } = await import("gitsheets-api/vite");
      // One rule for who may do what (server/authorize.ts): anyone reads and
      // suggests places; only someone on this computer accepts or rejects.
      plugins.push(
        gitsheetsApiVite({
          prefix: API_PREFIX,
          gitDir: repo.gitDir,
          branch: repo.ref,
          authorize,
          beforeWrite,
        }),
      );
    } catch (error) {
      if (error instanceof DataRepoError || error instanceof SettingsError) {
        console.error(`\n${error.message}\n`);
        process.exit(1);
      }
      throw error;
    }
  }

  return {
    plugins,
    server: {
      // The data clone changes under .data (a pull, later a write); it is not source.
      watch: { ignored: ["**/.data/**"] },
    },
    build: {
      // MapLibre GL alone is about 1 MB minified.
      chunkSizeWarningLimit: 1600,
    },
    define: {
      "import.meta.env.VITE_DATA_MODE": JSON.stringify(dataMode),
      "import.meta.env.VITE_PHLASK_DATA_SOURCE": JSON.stringify(dataSource),
    },
    resolve: {
      alias: {
        "@": path.resolve(projectRoot, "src"),
      },
    },
    // Serve MapLibre's published files as they are, so dev and build run the same bytes.
    optimizeDeps: {
      exclude: ["maplibre-gl"],
    },
  };
});
