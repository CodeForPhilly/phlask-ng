// A suggestion's pull request title and body (specs/behaviors/pull-requests.md
// § The pull request), from invented records: each case of the title, the
// fallbacks, the summary, and a stranger's hostile name.

import { describe, expect, test } from "bun:test";
import {
  type ChangedRecord,
  SUMMARY_FIELDS_MAX,
  TITLE_MAX,
  codeBlock,
  pullRequestTitle,
  summaryLines,
} from "../server/pull-request-text.ts";
import { SUMMARY_LINE, pullRequestBody } from "../server/pull-requests.ts";

const ID = "60dc53a5c6ca7acd9126";

const place = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 5248627662,
  resourceType: "BATHROOM",
  status: "OPERATIONAL",
  entryType: "OPEN",
  latitude: 39.95,
  longitude: -75.16,
  state: "PA",
  version: 1,
  dateCreated: "2026-12-20T15:04:05Z",
  lastModified: "2026-12-20T15:04:05",
  source: { type: "MANUAL" },
  verification: { verified: false, lastModified: "2026-12-20T15:04:05Z" },
  ...extra,
});

function edit(before: Record<string, unknown>, after: Record<string, unknown>): ChangedRecord {
  return { sheet: "resources", path: "bathroom/5248627662", status: "modified", before, after };
}

function added(after: Record<string, unknown>): ChangedRecord {
  return { sheet: "resources", path: "bathroom/5248627662", status: "added", before: null, after };
}

const titleOf = (...changes: ChangedRecord[]) =>
  pullRequestTitle({ changes, subject: "a subject the browser wrote" }, ID);

/** The body's parts outside its code block. */
function outsideCode(body: string): string {
  return body.replaceAll(/(`{3,})text\n[\s\S]*?\n\1/gu, "");
}

describe("the title", () => {
  test("an edit names the place and its path", () => {
    expect(titleOf(edit(place({ name: "Sugarhouse" }), place({ name: "Sugarhouse Cafe" })))).toBe(
      "Suggest an edit to Sugarhouse Cafe (bathroom/5248627662)",
    );
    // A name cleared by the edit: the name it had.
    expect(titleOf(edit(place({ name: "Sugarhouse" }), place()))).toBe(
      "Suggest an edit to Sugarhouse (bathroom/5248627662)",
    );
  });

  test("an edit with no name uses the address, then the path alone", () => {
    expect(
      titleOf(edit(place({ address: "1 Example St" }), place({ address: "2 Example St" }))),
    ).toBe("Suggest an edit to 2 Example St (bathroom/5248627662)");
    expect(
      titleOf(edit(place({ status: "OPERATIONAL" }), place({ status: "NONOPERATIONAL" }))),
    ).toBe("Suggest an edit to bathroom/5248627662");
  });

  test("a new place names its type and its name, its address, or its path", () => {
    expect(titleOf(added(place({ name: "Example Hall" })))).toBe(
      "Suggest a new bathroom: Example Hall",
    );
    expect(titleOf(added(place({ resourceType: "WATER", address: "1 Example St" })))).toBe(
      "Suggest a new water source at 1 Example St",
    );
    expect(titleOf(added(place({ resourceType: "FORAGE" })))).toBe(
      "Suggest a new foraging site (bathroom/5248627662)",
    );
    expect(titleOf(added(place({ resourceType: "SOMETHING_NEW", name: "X" })))).toBe(
      "Suggest a new place: X",
    );
  });

  test("a removal, and more than one record", () => {
    expect(
      titleOf({
        sheet: "resources",
        path: "food/9",
        status: "deleted",
        before: place({ name: "Gone" }),
        after: null,
      }),
    ).toBe("Suggest removing Gone (food/9)");
    expect(titleOf(added(place({ name: "A" })), added(place({ name: "B" })))).toBe(
      "Suggest a new bathroom: A, and 1 more",
    );
  });

  test("the subject only when the records cannot be read; the bare id only when neither can", () => {
    expect(
      pullRequestTitle({ changes: null, subject: "Suggest a new bathroom: Old way" }, ID),
    ).toBe("Suggest a new bathroom: Old way");
    expect(pullRequestTitle({ changes: [], subject: "  " }, ID)).toBe(`Submission ${ID}`);
    expect(pullRequestTitle({ changes: null, subject: null }, ID)).toBe(`Submission ${ID}`);
    // Records of another sheet are not a place: the subject.
    expect(
      pullRequestTitle(
        {
          changes: [{ sheet: "providers", path: "p/1", status: "added", before: null, after: {} }],
          subject: "Something else",
        },
        ID,
      ),
    ).toBe("Something else");
  });

  test("a hostile name: one line, inert, cut", () => {
    const name = `**Bold** [link](https://evil.example) @someone #12 <img src=x>\nSecond line\u0007 ${"x".repeat(500)}`;
    const title = titleOf(added(place({ name })));
    // oxlint-disable-next-line no-control-regex -- control characters are what must be gone
    expect(title).not.toMatch(/[@#<>\n\r\u0000-\u001f]/u);
    expect(title).not.toContain("://");
    expect([...title].length).toBeLessThanOrEqual(TITLE_MAX);
    expect(
      title.startsWith(
        "Suggest a new bathroom: **Bold** [link](https:\u2215\u2215evil.example) \uff20someone \uff0312 \u2039img src…",
      ),
    ).toBe(true);
    // The name part is cut to 60 characters, with an ellipsis.
    expect(title.endsWith("…")).toBe(true);
    expect(Array.from(title.slice("Suggest a new bathroom: ".length)).length).toBe(60);
  });
});

describe("the body", () => {
  test("an edit lists the fields that differ, before and after, and nothing the app sets", () => {
    const body = pullRequestBody(ID, "https://phlask.example.org", {
      changes: [
        edit(
          place({ name: "Sugarhouse", entryType: "OPEN" }),
          place({
            name: "Sugarhouse Cafe",
            entryType: "RESTRICTED",
            lastModified: "2026-12-24T10:00:00",
          }),
        ),
      ],
      subject: "not used",
    });
    expect(body).toBe(
      [
        `A suggestion sent through the map and taken by the phlask-ng server, submission \`${ID}\`.`,
        "",
        SUMMARY_LINE,
        "",
        "```text",
        "A change to bathroom/5248627662",
        "Name: Sugarhouse -> Sugarhouse Cafe",
        "Who can use it: Open to everyone -> Some limits on who can use it",
        "```",
        "",
        `Review it on the map: https://phlask.example.org/review/${ID}`,
        "",
        "Merge with a merge commit to accept. Close without merging to reject.",
        "",
        "Squash and rebase merges do not accept it: the suggestion stays open.",
      ].join("\n"),
    );
  });

  test("a new place: its type, name and address; none for what it lacks", () => {
    expect(
      summaryLines({
        changes: [
          added(
            place({
              name: "Example Hall",
              address: "1 Example St",
              city: "Philadelphia",
              zipCode: "19102",
            }),
          ),
        ],
        subject: null,
      }),
    ).toEqual([
      "A new bathroom at bathroom/5248627662",
      "Type: Bathroom",
      "Name: Example Hall",
      "Address: 1 Example St, Philadelphia, PA 19102",
    ]);
    expect(summaryLines({ changes: [added(place({ state: undefined }))], subject: null })).toEqual([
      "A new bathroom at bathroom/5248627662",
      "Type: Bathroom",
      "Name: none",
      "Address: none",
    ]);
  });

  test("records that cannot be read: no summary, the rest as before", () => {
    const body = pullRequestBody(ID, null, { changes: null, subject: "x" });
    expect(body).not.toContain(SUMMARY_LINE);
    expect(body).not.toContain("```");
    expect(body.startsWith("A suggestion sent through the map")).toBe(true);
  });

  test("at most 20 field lines, then how many more", () => {
    const before: Record<string, unknown> = place();
    const after: Record<string, unknown> = place();
    for (let index = 0; index < 25; index += 1) {
      before[`extra${index}`] = "a";
      after[`extra${index}`] = "b";
    }
    const lines = summaryLines({ changes: [edit(before, after)], subject: null });
    expect(lines.length).toBe(1 + SUMMARY_FIELDS_MAX + 1);
    expect(lines.at(-1)).toBe("and 5 more fields");
  });

  test("a hostile name stays in the code block, on one line, cut, and cannot close it", () => {
    const name = `\`\`\`\`\`\nclosed? **Bold** [link](https://evil.example) @someone #12 <img src=x>\n${"y".repeat(500)}`;
    const body = pullRequestBody(ID, null, { changes: [added(place({ name }))], subject: null });
    // The fence is longer than the five backticks in the name.
    expect(body).toContain("``````text\n");
    const outside = outsideCode(body);
    expect(outside).not.toContain("@someone");
    expect(outside).not.toContain("evil.example");
    expect(outside).not.toContain("<img");
    const nameLine = body.split("\n").find((line) => line.startsWith("Name: ")) ?? "";
    expect(nameLine).toContain("@someone");
    expect(Array.from(nameLine.slice("Name: ".length)).length).toBe(200);
    expect(nameLine.endsWith("…")).toBe(true);
    // Nothing about who sent it.
    expect(body).not.toMatch(/Anonymous|actor|sent at|2026-12-20/u);
  });

  test("the fence is at least three backticks and longer than any run inside", () => {
    expect(codeBlock(["a"])).toBe("```text\na\n```");
    expect(codeBlock(["a ```` b"])).toBe("`````text\na ```` b\n`````");
  });
});
