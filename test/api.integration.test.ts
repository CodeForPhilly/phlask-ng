// Builds a synthetic data repository, starts the app's own dev server config
// (vite.config.ts: the data bootstrap and the API mount) in this process, and
// reads through the typed client as the map does.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { createClient } from "gitsheets-api/client";
import { openRepo } from "gitsheets";
import { type ViteDevServer, createServer } from "vite";
import { DataRepoError, ensureDataRepo, pullDataRepo } from "../server/data-repo.ts";
import { SAMPLE_RESOURCES, buildSampleRepo } from "../server/sample-data.ts";
import { readDataSettings } from "../server/settings.ts";
import { API_PREFIX } from "../src/lib/config.ts";
import { loadMapData } from "../src/lib/data.ts";
import { DEFAULT_FILTERS, isShown } from "../src/lib/filters.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");
mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
const scratch = mkdtempSync(path.join(projectRoot, ".data/test/api-"));
const upstream = path.join(scratch, "upstream.git");
const author = { name: "Test", email: "test@noreply.invalid" };
const servers: ViteDevServer[] = [];
/** The API of the first checkout, bound to main. */
let mainApiUrl = "";

/** Starts the app's dev server config with these data settings; resolves to the API's base URL. */
async function startApp(env: Record<string, string>): Promise<string> {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    const server = await createServer({
      configFile: path.join(projectRoot, "vite.config.ts"),
      root: projectRoot,
      logLevel: "silent",
      server: { port: 5391, strictPort: false },
    });
    servers.push(server);
    await server.listen();
    const local = server.resolvedUrls?.local[0];
    if (!local) {
      throw new Error("The dev server has no local URL");
    }
    return new URL(API_PREFIX, local).toString();
  } finally {
    process.env = saved;
  }
}

/** Adds one invented water place to `branch` of the upstream (creating the branch from main). */
async function addPlace(id: number, branch: string): Promise<void> {
  const repo = await openRepo({ gitDir: upstream, branch: "main" });
  await repo.transact(
    { message: `Add place ${id}`, author, parent: "main", branch },
    async (tx) => {
      await tx.sheet("resources").upsert({
        ...(SAMPLE_RESOURCES[0] as unknown as Record<string, unknown>),
        id,
        name: `Test place ${id}`,
      });
    },
  );
}

beforeAll(async () => {
  await buildSampleRepo(upstream, projectRoot);
});

afterAll(async () => {
  await Promise.all(servers.map((server) => server.close()));
  rmSync(scratch, { recursive: true, force: true });
});

describe("the data API, mounted as the app mounts it", () => {
  let apiUrl = "";
  const dataDir = path.join(scratch, "checkout-a");

  test("the dev server clones the data and serves both sheets", async () => {
    apiUrl = await startApp({
      PHLASK_DATA_UPSTREAM: upstream,
      PHLASK_DATA_REF: "main",
      PHLASK_DATA_DIR: dataDir,
    });
    mainApiUrl = apiUrl;
    const client = createClient({ baseUrl: apiUrl });
    const health = await client.health();
    expect(health.branch).toBe("main");
    const sheets = await client.sheets();
    expect(sheets.sheets.map((sheet) => sheet.name)).toEqual(["providers", "resources"]);
  });

  test("the map's loader reads every place and provider at one commit", async () => {
    const client = createClient({ baseUrl: apiUrl });
    const data = await loadMapData(undefined, client);
    expect(data.branch).toBe("main");
    expect(data.commit).toMatch(/^[0-9a-f]{40}$/u);
    expect(data.places).toHaveLength(SAMPLE_RESOURCES.length);
    expect(data.places.every((place) => place.coordinates !== null)).toBe(true);
    expect(data.providers.get("example-food-network")?.name).toBe("Example Food Network");

    const shown = data.places.filter((place) => isShown(place.resource, DEFAULT_FILTERS));
    const operational = SAMPLE_RESOURCES.filter((resource) => resource.status === "OPERATIONAL");
    expect(shown).toHaveLength(operational.length);

    const pantry = data.places.find((place) => place.path === "food/201");
    expect(pantry?.resource.food?.foodType).toEqual(["NON_PERISHABLE", "PERISHABLE"]);
  });

  test("a read pinned to a commit is cacheable for good; a read by branch is not", async () => {
    const client = createClient({ baseUrl: apiUrl });
    const { commit } = await client.health();
    const base = `${apiUrl}/v0/sheets/resources/records?format=geojson`;
    const pinned = await fetch(`${base}&ref=${commit}`);
    expect(pinned.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(pinned.headers.get("gitsheets-commit")).toBe(commit);
    const live = await fetch(`${base}&ref=main`);
    expect(live.headers.get("cache-control")).toBe("no-cache");
  });

  test("`data:pull` brings in a change made upstream, and the API serves it", async () => {
    await addPlace(901, "main");
    const settings = readDataSettings(
      { PHLASK_DATA_UPSTREAM: upstream, PHLASK_DATA_DIR: dataDir },
      projectRoot,
    );
    const before = (await ensureDataRepo(settings)).commit;
    const result = await pullDataRepo(settings);
    expect(result.before).toBe(before);
    expect(result.repo.commit).not.toBe(before);

    const data = await loadMapData(undefined, createClient({ baseUrl: apiUrl }));
    expect(data.commit).toBe(result.repo.commit);
    expect(data.places.map((place) => place.path)).toContain("water/901");
  });
});

describe("every checkout has its own data", () => {
  test("a clone bound to another branch serves that branch's records", async () => {
    await addPlace(902, "review");
    const apiUrl = await startApp({
      PHLASK_DATA_UPSTREAM: upstream,
      PHLASK_DATA_REF: "review",
      PHLASK_DATA_DIR: path.join(scratch, "checkout-b"),
    });
    const data = await loadMapData(undefined, createClient({ baseUrl: apiUrl }));
    expect(data.branch).toBe("review");
    expect(data.places.map((place) => place.path)).toContain("water/902");

    const main = await loadMapData(undefined, createClient({ baseUrl: mainApiUrl }));
    expect(main.branch).toBe("main");
    expect(main.commit).not.toBe(data.commit);
    expect(main.places.map((place) => place.path)).not.toContain("water/902");
  });
});

describe("data bootstrap failures", () => {
  test("an upstream that cannot be reached fails with a plain message", async () => {
    const settings = readDataSettings(
      {
        PHLASK_DATA_UPSTREAM: path.join(scratch, "missing.git"),
        PHLASK_DATA_DIR: path.join(scratch, "checkout-c"),
      },
      projectRoot,
    );
    const failure = ensureDataRepo(settings);
    await expect(failure).rejects.toBeInstanceOf(DataRepoError);
    await expect(failure).rejects.toThrow(
      /Could not copy the data repository[\s\S]*PHLASK_DATA_UPSTREAM/u,
    );
  });

  test("a branch the data repository does not have fails with a plain message", async () => {
    const settings = readDataSettings(
      {
        PHLASK_DATA_UPSTREAM: upstream,
        PHLASK_DATA_REF: "nope",
        PHLASK_DATA_DIR: path.join(scratch, "checkout-d"),
      },
      projectRoot,
    );
    await expect(ensureDataRepo(settings)).rejects.toThrow(/has no branch "nope"/u);
  });
});
