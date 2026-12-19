import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
} from "../../support/bootstrap-cli-fixture.ts";

const temporaryRoot = bootstrapCliFixture();

const shippedWhole = [
  ".github/ISSUE_TEMPLATE/issue.md",
  ".github/copilot-instructions.md",
  ".github/instructions/src.instructions.md",
  ".github/pull_request_template.md",
  ".changeset/README.md",
];

test("Bootstrap records in .template.json the sha256 of every Markdown file it wrote, after filling in its tokens, so the prose gate can skip unchanged template files", async () => {
  const destination = join(temporaryRoot(), "recorded-files");
  const result = await invokeIn(ROOT, process.env, [
    "--destination",
    destination,
    "--source-packet",
    "https://example.test/packets/x.md",
    "--json",
  ]);
  expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  const stamp: unknown = JSON.parse(
    await readFile(join(destination, ".template.json"), "utf8"),
  );
  const recorded = new Map<string, unknown>(
    Object.entries(
      new Map<string, unknown>(
        Object.entries(
          typeof stamp === "object" && stamp !== null ? stamp : {},
        ),
      ).get("templateFilesSha256") ?? {},
    ),
  );
  for (const path of [...shippedWhole, "AGENTS.md", "README.md"])
    expect(recorded.has(path), path).toBe(true);
  for (const [path, hash] of recorded) {
    const text = await readFile(join(destination, path), "utf8");
    expect(hash, path).toBe(createHash("sha256").update(text).digest("hex"));
  }
}, 120_000);
