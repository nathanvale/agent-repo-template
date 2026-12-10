import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { isGatedTemplatePath } from "../../../src/changesets/rules.ts";
import { ROOT } from "../../support/changesets-gate-fixture.ts";

const bootstrapEntry = "src/bootstrap/bootstrap.ts";
const kernelPinNames = [
  "clonePin",
  "findSiblingKernel",
  "generatedPin",
  "readKernelPin",
] as const;

function importedFrom(entry: string): Map<string, string> {
  const source = readFileSync(join(ROOT, entry), "utf8");
  const found = new Map<string, string>();
  for (const match of source.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g,
  )) {
    const [, names = "", specifier = ""] = match;
    const path = relative(ROOT, join(ROOT, dirname(entry), specifier));
    for (const name of names.split(",")) {
      const bare = name.replace(/^\s*type\s+/, "").trim();
      if (bare !== "") found.set(bare, path);
    }
  }
  return found;
}

describe("changeset gate over the kernel pin code bootstrap reaches", () => {
  test("every module that defines kernel pin code bootstrap imports is a gated path", () => {
    const modules = importedFrom(bootstrapEntry);
    for (const name of kernelPinNames) {
      const path = modules.get(name) ?? `${name} not imported`;
      expect([name, path, isGatedTemplatePath(path)]).toEqual([
        name,
        path,
        true,
      ]);
    }
  });
});
