// Builds a small, invented PHLASK data repository: the same sheets and
// contracts as the real one, with a dozen made-up places. It lets anyone run
// the app with no access to the real data, and it is what the tests read.
//
// Every name, address and description here is invented.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { openRepo, stringifyRecord } from "gitsheets";
import { type Provider, type Resource } from "../src/lib/contracts.gen.ts";

const AUTHOR = { name: "phlask-ng sample data", email: "sample-data@noreply.invalid" };

// gitsheets finds a place's point from the resources contract, which marks
// `latitude` and `longitude` with `x-gitsheets-role`; the data API reads the
// same marks. `[gitsheet.submissions]` lets the data API take suggestions for
// this sheet, new places and edits but not deletions, for review
// (specs/behaviors/suggestions.md § The data's policy). There is no
// `[gitsheet.attachments]`, so it takes no photos.
const RESOURCES_CONFIG = `# Places on the PHLASK map. Grouped by type for browsing; the id alone is unique.
[gitsheet]
root = 'resources'
path = '\${{ resourceType.toLowerCase() }}/\${{ id }}'
implements = ['phlask.me/resources/v1']

[gitsheet.fields.providers]
reference = { sheet = 'providers' }

# Suggestions from the app, reviewed before they land (gitsheets-api).
[gitsheet.submissions]
mode = 'submission'
allow = ['create', 'update']
`;

const PROVIDERS_CONFIG = `# Organizations whose listings appear on the map.
[gitsheet]
root = 'providers'
path = '\${{ slug }}'
implements = ['phlask.me/providers/v1']
`;

const CONTRACTS = ["phlask.me/resources/v1", "phlask.me/providers/v1"];

export const SAMPLE_PROVIDERS: Provider[] = [
  {
    slug: "example-food-network",
    id: 1,
    name: "Example Food Network",
    websiteUrl: "https://example.org/food-network",
    createdAt: "2026-01-05T12:00:00Z",
  },
  {
    slug: "sample-orchard-club",
    id: 2,
    name: "Sample Orchard Club",
    createdAt: "2026-02-10T12:00:00Z",
  },
];

const base = {
  state: "PA",
  city: "Philadelphia",
  entryType: "OPEN",
  version: 1,
  dateCreated: "2026-03-01T15:00:00Z",
  lastModified: "2026-03-01T15:00:00",
  source: { type: "MANUAL" },
  verification: { verified: true, lastModified: "2026-03-02T15:00:00Z" },
} as const;

/** Nine open hours, Monday to Friday. */
const weekdayHours = [1, 2, 3, 4, 5].map((day) => ({
  open: { date: "2026-03-02", day, hour: 9, minute: 0, truncated: false },
  close: { date: "2026-03-02", day, hour: 17, minute: 30, truncated: false },
}));

export const SAMPLE_RESOURCES: Resource[] = [
  {
    ...base,
    id: 101,
    resourceType: "WATER",
    status: "OPERATIONAL",
    name: "Example Square bottle filler",
    address: "100 Example St",
    zipCode: "19102",
    latitude: 39.9526,
    longitude: -75.1652,
    description: "Invented sample place. A bottle filler by the north gate.",
    water: { dispenserType: ["BOTTLE_FILLER"], tags: ["WHEELCHAIR_ACCESSIBLE", "FILTERED"] },
  },
  {
    ...base,
    id: 102,
    resourceType: "WATER",
    status: "OPERATIONAL",
    address: "200 Sample Ave",
    latitude: 39.9612,
    longitude: -75.1491,
    water: { dispenserType: ["DRINKING_FOUNTAIN"] },
  },
  {
    ...base,
    id: 103,
    resourceType: "WATER",
    status: "NONOPERATIONAL",
    name: "Placeholder Rec Center fountain",
    address: "300 Placeholder Rd",
    latitude: 39.9401,
    longitude: -75.1803,
    description: "Invented sample place. Shut off for the winter.",
    water: { dispenserType: ["DRINKING_FOUNTAIN"], tags: ["BYOB"] },
  },
  {
    ...base,
    id: 201,
    resourceType: "FOOD",
    status: "OPERATIONAL",
    name: "Example Community Pantry",
    address: "400 Example St",
    zipCode: "19123",
    latitude: 39.9668,
    longitude: -75.1402,
    entryType: "RESTRICTED",
    description: "Invented sample place. Bring a bag.",
    guidelines: "One visit a week.",
    hours: weekdayHours,
    providers: ["example-food-network"],
    food: {
      foodType: ["NON_PERISHABLE", "PERISHABLE"],
      distributionType: ["PICKUP"],
      organizationName: "Example Food Network",
      organizationType: "NON_PROFIT",
      tags: ["NO_ID_REQUIRED"],
    },
  },
  {
    ...base,
    id: 202,
    resourceType: "FOOD",
    status: "OPERATIONAL",
    name: "Sample Hot Meals",
    address: "500 Sample Ave",
    latitude: 39.9789,
    longitude: -75.1561,
    food: { foodType: ["PREPARED"], distributionType: ["EAT_ON_SITE"] },
  },
  {
    ...base,
    id: 203,
    resourceType: "FOOD",
    status: "HIDDEN",
    name: "Hidden sample fridge",
    latitude: 39.9302,
    longitude: -75.1601,
    food: { foodType: ["PERISHABLE"] },
  },
  {
    ...base,
    id: 301,
    resourceType: "FORAGE",
    status: "OPERATIONAL",
    name: "Example Park pawpaws",
    latitude: 39.9846,
    longitude: -75.1914,
    entryType: "UNSURE",
    providers: ["sample-orchard-club"],
    forage: { forageType: ["FRUIT"], tags: ["MEDICINAL"] },
  },
  {
    ...base,
    id: 302,
    resourceType: "FORAGE",
    status: "OPERATIONAL",
    latitude: 39.9455,
    longitude: -75.2101,
    forage: { forageType: ["NUT", "LEAVES"] },
  },
  {
    ...base,
    id: 303,
    resourceType: "FORAGE",
    status: "OPERATIONAL",
    name: "Sample Lane serviceberries",
    latitude: 39.9213,
    longitude: -75.1702,
    forage: { forageType: ["FRUIT", "FLOWERS"] },
  },
  {
    ...base,
    id: 401,
    resourceType: "BATHROOM",
    status: "OPERATIONAL",
    name: "Example Library restroom",
    address: "600 Example St",
    latitude: 39.9591,
    longitude: -75.1712,
    hours: weekdayHours,
    bathroom: { tags: ["WHEELCHAIR_ACCESSIBLE", "GENDER_NEUTRAL", "CHANGING_TABLE"] },
  },
  {
    ...base,
    id: 402,
    resourceType: "BATHROOM",
    status: "OPERATIONAL",
    address: "700 Sample Ave",
    latitude: 39.9502,
    longitude: -75.1452,
  },
  {
    ...base,
    id: 403,
    resourceType: "BATHROOM",
    status: "OPERATIONAL",
    name: "Placeholder Station restroom",
    latitude: 39.9557,
    longitude: -75.1819,
    source: { type: "WEB_SCRAPE", url: "https://example.org/restrooms" },
    verification: { verified: false, lastModified: "2026-03-02T15:00:00Z" },
    bathroom: { tags: ["SINGLE_OCCUPANCY"] },
  },
];

function git(args: string[], cwd?: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * Creates a bare gitsheets repository at `gitDir` holding the sample records
 * on `branch`, replacing anything already there. The contracts are read from
 * `projectRoot`'s contracts/ folder. Resolves to the tip commit.
 */
export async function buildSampleRepo(
  gitDir: string,
  projectRoot: string,
  branch = "main",
): Promise<string> {
  rmSync(gitDir, { recursive: true, force: true });
  mkdirSync(path.dirname(gitDir), { recursive: true });
  git(["init", "--quiet", "--bare", `--initial-branch=${branch}`, gitDir]);

  const repo = await openRepo({ gitDir, branch });
  await repo.transact(
    { message: "Configure the resources and providers sheets", author: AUTHOR },
    async (tx) => {
      tx.writeFile(".gitsheets/resources.toml", RESOURCES_CONFIG);
      tx.writeFile(".gitsheets/providers.toml", PROVIDERS_CONFIG);
      for (const name of CONTRACTS) {
        // Vendored as `gitsheets contracts adopt` does: the contract in canonical
        // TOML, geometry marks included.
        const document = JSON.parse(
          readFileSync(path.join(projectRoot, "contracts", `${name}.json`), "utf8"),
        ) as Record<string, unknown>;
        tx.writeFile(`.gitsheets/contracts/${name}.toml`, stringifyRecord(document));
      }
    },
  );

  const result = await repo.transact(
    { message: "Add invented sample records", author: AUTHOR },
    async (tx) => {
      const providers = tx.sheet("providers");
      const resources = tx.sheet("resources");
      await Promise.all([
        ...SAMPLE_PROVIDERS.map((provider) => providers.upsert({ ...provider })),
        ...SAMPLE_RESOURCES.map((resource) =>
          resources.upsert(structuredClone(resource) as unknown as Record<string, unknown>),
        ),
      ]);
    },
  );
  if (result.commitHash === null) {
    throw new Error("The sample records made no commit");
  }
  return result.commitHash;
}

/** Builds the sample repository unless one is already there. */
export async function ensureSampleRepo(gitDir: string, projectRoot: string): Promise<void> {
  if (!existsSync(path.join(gitDir, "HEAD"))) {
    await buildSampleRepo(gitDir, projectRoot);
  }
}
