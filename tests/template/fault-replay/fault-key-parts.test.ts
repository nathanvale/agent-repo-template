import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  faultResultStoreVariable,
  rememberedLine,
} from "../../support/fault-result-store-fixture.ts";
import { write } from "../../support/fixture-files.ts";
import { commit, commitIn, gitOutput } from "../../support/git-fixture.ts";
import {
  addFault,
  createPlantedFaultFixture,
  guarded,
  timeout,
  verdicts,
} from "../../support/planted-fault-fixture.ts";

const { faultReplay, folder, repositoryWithFault } =
  createPlantedFaultFixture();

// Interface: the replay keys each fault in the commit it builds from the
// working tree, so a test changes a key part by writing the file, uncommitted.
async function rememberedFault() {
  const fixture = await repositoryWithFault({});
  const env = {
    [faultResultStoreVariable]: join(folder("fault-key-parts-"), "store"),
  };
  const first = await faultReplay(fixture.root, [fixture.id], { env });
  expect(verdicts(first.lines)).toEqual([`KILLED ${fixture.id}`]);
  return { ...fixture, env };
}

async function expectReplayed(
  root: string,
  id: string,
  env: Readonly<Record<string, string>>,
): Promise<void> {
  const again = await faultReplay(root, [id], { env });
  expect(verdicts(again.lines)).toEqual([`KILLED ${id}`]);
  expect(again.lines.join("\n")).not.toContain(rememberedLine(1));
  expect(again.exit).toBe(0);
}

function appended(root: string, path: string, line: string): void {
  write(root, path, `${readFileSync(join(root, path), "utf8")}${line}\n`);
}

const sharedFiles = [
  "mise.toml",
  "bunfig.toml",
  "mise.lock",
  "tsconfig.json",
  "tsconfig.base.json",
] as const;

const sharedFileText: {
  readonly [path in (typeof sharedFiles)[number]]: string;
} = {
  "mise.toml": "# touched\n",
  "bunfig.toml": "# touched\n",
  "mise.lock": "# touched\n",
  "tsconfig.json": "{}\n",
  "tsconfig.base.json": "{}\n",
};

describe("each Fault key part", () => {
  test(
    "FP.record changing the Fault record replays the fault",
    async () => {
      const { root, id, env } = await rememberedFault();
      const path = `tests/planted-faults/fault-records/${id}.json`;
      const record: unknown = JSON.parse(
        readFileSync(join(root, path), "utf8"),
      );
      write(
        root,
        path,
        `${JSON.stringify({ ...Object(record), source: "edited source" }, null, 2)}\n`,
      );
      await expectReplayed(root, id, env);
    },
    timeout,
  );

  test(
    "FP.patch changing the patch replays the fault",
    async () => {
      const { root, id, killed, env } = await rememberedFault();
      appended(root, killed.patch, "");
      await expectReplayed(root, id, env);
    },
    timeout,
  );

  test(
    "FP.test-file changing the test file replays the fault",
    async () => {
      const { root, id, env } = await rememberedFault();
      appended(root, "tests/limit.test.ts", "// touched");
      await expectReplayed(root, id, env);
    },
    timeout,
  );

  test.each(sharedFiles)(
    "FP.shared %s changing it replays the fault",
    async (path) => {
      const { root, id, env } = await rememberedFault();
      write(root, path, sharedFileText[path]);
      await expectReplayed(root, id, env);
    },
    timeout,
  );

  // Platform: the replay runs bun install --frozen-lockfile when bun.lock
  // exists, and the fixture has no dependency to lock, so any bun.lock fails
  // that install. Reaching it proves the fault was replayed, not remembered.
  test(
    "FP.shared bun.lock changing it replays the fault",
    async () => {
      const { root, id, env } = await rememberedFault();
      write(root, "bun.lock", "{}\n");
      const again = await faultReplay(root, [id], { env });
      const output = again.lines.join("\n");
      expect(output).not.toContain(rememberedLine(1));
      expect(output).toContain(
        `bun install --frozen-lockfile failed while replaying ${id}`,
      );
    },
    timeout,
  );

  test(
    "FP.absent an absent shared file made empty replays the fault",
    async () => {
      const { root, id, env } = await rememberedFault();
      write(root, "mise.lock", "");
      await expectReplayed(root, id, env);
    },
    timeout,
  );

  test(
    "FP.unrelated changing a file outside every key part keeps the fault remembered",
    async () => {
      const { root, id, env } = await rememberedFault();
      write(root, "docs/unrelated.md", "# Unrelated\n");
      appended(root, ".gitignore", "unrelated/");
      const again = await faultReplay(root, [id], { env });
      expect(verdicts(again.lines)).toEqual([]);
      expect(again.lines.join("\n")).toContain(rememberedLine(1));
      expect(again.exit).toBe(0);
    },
    timeout,
  );
});

// Interface: when the anchor has left the hunk-named file, replay places the
// patch into whichever tracked file holds it, so the hunk-named file and the
// placed-into file are two different key parts.
async function movedAnchorFault() {
  const fixture = await repositoryWithFault({});
  write(fixture.root, "src/limit.ts", 'export { limit } from "./moved.ts";\n');
  write(fixture.root, "src/moved.ts", guarded);
  const env = {
    [faultResultStoreVariable]: join(folder("fault-key-moved-"), "store"),
  };
  const first = await faultReplay(fixture.root, [fixture.id], { env });
  expect(verdicts(first.lines)).toEqual([`KILLED ${fixture.id}`]);
  return { ...fixture, env };
}

describe("a patch placed outside its hunk-named file", () => {
  test(
    "FP.hunk-named changing the file the hunks name replays the fault",
    async () => {
      const { root, id, env } = await movedAnchorFault();
      appended(root, "src/limit.ts", "// touched");
      await expectReplayed(root, id, env);
    },
    timeout,
  );

  test(
    "FP.placed-into changing the file the patch is placed into replays the fault",
    async () => {
      const { root, id, env } = await movedAnchorFault();
      appended(root, "src/moved.ts", "// touched");
      await expectReplayed(root, id, env);
    },
    timeout,
  );
});

const clampTest = `import { expect, test } from "bun:test";
import { clamp } from "../src/clamp.ts";

test("C.refuses NaN", () => {
  expect(() => clamp(Number.NaN)).toThrow("clamp must be a number");
});
`;
const unguardedClamp = `export function clamp(value: number): number {
  return value;
}
`;
const guardedClamp = `export function clamp(value: number): number {
  if (Number.isNaN(value)) throw new TypeError("clamp must be a number");
  return value;
}
`;

test(
  "FP.merge merging a base that changed one fault's patched file replays only that fault",
  async () => {
    const { root, id } = await repositoryWithFault({});
    commit(root, "add clamp", { "src/clamp.ts": unguardedClamp });
    const fix = commit(root, "fix: refuse a NaN clamp", {
      "src/clamp.ts": guardedClamp,
      "tests/clamp.test.ts": clampTest,
    });
    const added = await addFault(
      root,
      fix,
      "src/clamp.ts",
      "tests/clamp.test.ts",
      "^C\\.refuses ",
    );
    expect(added.exit).toBe(0);
    gitOutput(root, "add", "--", "tests/planted-faults");
    gitOutput(root, "commit", "--quiet", "-m", "record the clamp fault");
    const clampId = `${fix}-clamp`;
    const ids = ["--id", id, "--id", clampId];
    const env = {
      [faultResultStoreVariable]: join(folder("fault-key-merge-"), "store"),
    };
    const first = await faultReplay(root, ids, { env });
    expect(verdicts(first.lines)).toEqual([
      `KILLED ${id}`,
      `KILLED ${clampId}`,
    ]);

    gitOutput(root, "checkout", "--quiet", "-b", "base");
    commitIn(root, "base changes clamp", {
      "src/clamp.ts": `${guardedClamp}// changed on the base\n`,
    });
    gitOutput(root, "checkout", "--quiet", "main");
    gitOutput(root, "merge", "--quiet", "--no-ff", "--no-edit", "base");

    const merged = await faultReplay(root, ids, { env });
    expect(verdicts(merged.lines)).toEqual([`KILLED ${clampId}`]);
    expect(merged.lines.join("\n")).toContain(rememberedLine(1));
    expect(merged.exit).toBe(0);
  },
  timeout * 2,
);
