import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { refusalsWithoutPlantedFault } from "../../../src/planted-faults/planted-faults.ts";
import {
  createPlantedFaultFixture,
  headOf,
  recorded,
} from "../../support/planted-fault-in-process-fixture.ts";
import { commit } from "../../support/git-fixture.ts";

const { folder, isolated, planted } = createPlantedFaultFixture();

function failingCatFile(): <Result>(
  work: () => Promise<Result>,
) => Promise<Result> {
  const real = Bun.which("git");
  if (real === null) throw new Error("No git on PATH.");
  const tools = folder("refusal-coverage-failing-cat-file-");
  writeFileSync(
    join(tools, "git"),
    `#!/bin/sh\nif [ "$1" = cat-file ] && [ "$2" = --batch ]; then echo "fatal: planted cat-file failure" >&2; exit 128; fi\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
  return async (work) => {
    const path = process.env.PATH;
    process.env.PATH = `${tools}:${path}`;
    try {
      return await work();
    } finally {
      process.env.PATH = path;
    }
  };
}

const refusal =
  'export function named(name: string): string {\n  if (name === "") throw new Error("The name is empty. Repair: pass a name.");\n  return name;\n}\n';

function faultedBase() {
  const fixture = planted();
  recorded(fixture.root, [fixture.fault]);
  return { ...fixture, base: headOf(fixture.root) };
}

describe("refusalsWithoutPlantedFault", () => {
  test("names a new Repair line in a shell script with no planted fault", async () => {
    const { root, base } = faultedBase();
    commit(root, "add a hook", {
      "scripts/hook.sh":
        '#!/bin/sh\necho "The hook failed. Repair: run it again." >&2\n',
    });
    const { result } = await isolated(() =>
      refusalsWithoutPlantedFault(root, base),
    );
    expect(result).toEqual([{ file: "scripts/hook.sh", line: 2 }]);
  });

  test("passes a Repair line moved unchanged out of another file", async () => {
    const { root } = faultedBase();
    commit(root, "add a refusal", { "src/named.ts": refusal });
    const base = headOf(root);
    commit(root, "move the refusal", {
      "src/named.ts": null,
      "src/renamed.ts": refusal.replace("named(", "renamed("),
    });
    const { result } = await isolated(() =>
      refusalsWithoutPlantedFault(root, base),
    );
    expect(result).toEqual([]);
  });

  test("names the cat-file failure and its Repair when git cannot read the planted faults at head", async () => {
    const { root, base } = faultedBase();
    commit(root, "add a refusal", { "src/named.ts": refusal });
    const withFailingCatFile = failingCatFile();
    const message = await isolated(() =>
      withFailingCatFile(async () => {
        try {
          await refusalsWithoutPlantedFault(root, base);
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
        return "no error";
      }),
    );
    expect(message.result).toContain("git cat-file --batch could not read");
    expect(message.result).toContain("planted cat-file failure");
    expect(message.result).toContain("Repair:");
  });
});
