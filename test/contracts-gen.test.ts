import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { OUTPUT, generate } from "../scripts/generate-types.ts";

test("src/lib/contracts.gen.ts is current with contracts/ (run `bun run types:generate` if not)", () => {
  const committed = readFileSync(path.resolve(import.meta.dirname, "..", OUTPUT), "utf8");
  expect(committed).toBe(generate());
});
