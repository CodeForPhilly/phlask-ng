import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { gitsheetsApi, localBackend } from "gitsheets-api";
import {
  LOCAL_MAINTAINER,
  LOOKS_AUTOMATED,
  NOT_FROM_FORM,
  NOT_LOCAL,
  ONLY_PLACES,
  TOO_QUICK,
  authorize,
  beforeWrite,
  decide,
} from "../server/authorize.ts";
import { buildSampleRepo } from "../server/sample-data.ts";
import { projectRoot } from "./support/devServer.ts";

const local = { remoteAddress: "127.0.0.1", host: "localhost:5173" };
const submit = { formAge: "4000" };

describe("the rule", () => {
  test("anyone reads, from anywhere", () => {
    expect(decide("read", { remoteAddress: "203.0.113.9", host: "phlask.example.org" })).toEqual({
      allow: true,
      actor: { kind: "anonymous" },
    });
  });

  test("anyone submits, when the spam checks pass", () => {
    expect(
      decide("submit", { remoteAddress: "203.0.113.9", host: "phlask.example.org", ...submit }),
    ).toEqual({ allow: true, actor: { kind: "anonymous" } });
  });

  test("a submission with the honeypot filled, too quick, or not from the form is refused", () => {
    expect(decide("submit", { ...submit, trap: "https://spam.example" })).toMatchObject({
      allow: false,
      status: 403,
      message: LOOKS_AUTOMATED,
    });
    expect(decide("submit", { formAge: "2999" })).toMatchObject({
      allow: false,
      message: TOO_QUICK,
    });
    expect(decide("submit", {})).toMatchObject({ allow: false, message: NOT_FROM_FORM });
    expect(decide("submit", { formAge: "soon" })).toMatchObject({
      allow: false,
      message: NOT_FROM_FORM,
    });
    expect(decide("submit", { ...submit, trap: "  " })).toMatchObject({ allow: true });
  });

  for (const action of ["accept", "reject", "write"] as const) {
    test(`${action} only from this computer`, () => {
      expect(decide(action, local)).toEqual({ allow: true, actor: LOCAL_MAINTAINER });
      expect(decide(action, { remoteAddress: "::1", host: "[::1]:4174" })).toMatchObject({
        allow: true,
      });
      expect(
        decide(action, { remoteAddress: "::ffff:127.0.0.1", host: "127.0.0.1" }),
      ).toMatchObject({
        allow: true,
      });
      // Another machine on the network.
      expect(decide(action, { remoteAddress: "192.168.1.20", host: "localhost:5173" })).toEqual({
        allow: false,
        status: 403,
        message: NOT_LOCAL,
      });
      // A proxy on this machine forwarding the public name, or DNS rebinding.
      expect(
        decide(action, { remoteAddress: "127.0.0.1", host: "phlask.example.org" }),
      ).toMatchObject({
        allow: false,
      });
      // A page on another origin posting through the maintainer's browser.
      expect(decide(action, { ...local, origin: "https://evil.example" })).toMatchObject({
        allow: false,
      });
      expect(decide(action, { ...local, origin: "http://localhost:5174" })).toMatchObject({
        allow: false,
      });
      expect(decide(action, { ...local, origin: "http://localhost:5173" })).toMatchObject({
        allow: true,
      });
      expect(decide(action, {})).toMatchObject({ allow: false });
    });
  }

  test("only read and submit are anonymous", () => {
    for (const action of ["read", "submit", "accept", "reject", "write"] as const) {
      const decision = decide(action, { ...local, ...submit });
      expect(decision.allow && decision.actor.kind).toBe(
        action === "read" || action === "submit" ? "anonymous" : "person",
      );
    }
  });
});

const change = (sheet: string) => ({
  op: "upsert" as const,
  sheet,
  path: "water/1",
  exists: false,
});

describe("what a write may touch", () => {
  const request = {} as FastifyRequest;
  const actor = { kind: "anonymous" } as const;

  test("a suggestion may change the resources sheet", () => {
    expect(
      beforeWrite(request, { action: "submit", actor, changes: [change("resources")] }),
    ).toBeUndefined();
  });

  test("a suggestion that touches any other sheet is refused with a 403", () => {
    let refused: unknown;
    try {
      void beforeWrite(request, {
        action: "submit",
        actor,
        changes: [change("resources"), change("providers")],
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ message: ONLY_PLACES, status: 403 });
  });

  test("the maintainer's own writes and reviews are not limited by sheet", () => {
    const maintainer = LOCAL_MAINTAINER;
    for (const action of ["write", "accept", "reject"] as const) {
      expect(
        beforeWrite(request, { action, actor: maintainer, changes: [change("providers")] }),
      ).toBeUndefined();
    }
  });
});

describe("through the data API", () => {
  mkdirSync(path.join(projectRoot, ".data/test"), { recursive: true });
  const scratch = mkdtempSync(path.join(projectRoot, ".data/test/authorize-"));
  let app: FastifyInstance;

  beforeAll(async () => {
    const gitDir = path.join(scratch, "data.git");
    await buildSampleRepo(gitDir, projectRoot);
    app = Fastify();
    await app.register(gitsheetsApi, {
      prefix: "/api",
      backend: localBackend({ gitDir, branch: "main", submodule: null }),
      authorize,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  test("a reject from another machine is a 403 that says why", async () => {
    const reply = await app.inject({
      method: "POST",
      url: "/api/v0/submissions/00000000000000000000/reject",
      remoteAddress: "192.168.1.20",
      headers: { host: "localhost:5173" },
    });
    expect(reply.statusCode).toBe(403);
    expect(reply.json()).toMatchObject({ code: "not_authorized", detail: NOT_LOCAL });
  });

  test("the same reject from this computer gets past authorize", async () => {
    const reply = await app.inject({
      method: "POST",
      url: "/api/v0/submissions/00000000000000000000/reject",
      remoteAddress: "127.0.0.1",
      headers: { host: "localhost:5173" },
    });
    expect(reply.json()).toMatchObject({ code: "submission_not_found" });
  });

  test("a submission without the form's header is refused before its body is read", async () => {
    const reply = await app.inject({
      method: "POST",
      url: "/api/v0/submissions",
      headers: { host: "phlask.example.org", "content-type": "application/json" },
      payload: "{}",
    });
    expect(reply.statusCode).toBe(403);
    expect(reply.json()).toMatchObject({ code: "not_authorized", detail: NOT_FROM_FORM });
  });
});
