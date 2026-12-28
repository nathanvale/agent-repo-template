import { expect, test } from "bun:test";
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type Finished,
  runFallowGate,
} from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const installed = join(import.meta.dir, "../../..", "node_modules");
const recordedHits = "recorded-hits/fallow-dead-code.json";
const folder = ownedFolders();
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const output = (done: Finished) => `${done.stderr}${done.stdout}`;

function writeFiles(root: string, files: Readonly<Record<string, string>>) {
  for (const [path, text] of Object.entries(files)) write(root, path, text);
}

function shopSource(use: string, extra = ""): string {
  return `import { greeting } from "made-up-words";\nimport { word } from "words";\n${extra}\nconsole.log(${use}, word);\n`;
}

function pushedWorkspace(): string {
  const root = folder("fallow-gate-workspace-");
  initRepository(root);
  symlinkSync(installed, join(root, "node_modules"));
  const words = "packages/shop/node_modules/made-up-words";
  writeFiles(root, {
    [`${words}/package.json`]: json({
      name: "made-up-words",
      version: "1.0.0",
      type: "module",
      main: "index.js",
      types: "index.d.ts",
    }),
    [`${words}/index.js`]: 'export const greeting = "hello";\n',
    [`${words}/index.d.ts`]: "export const greeting: string;\n",
  });
  symlinkSync("../../words", join(root, "packages/shop/node_modules/words"));
  const files = {
    ".gitignore": "node_modules\n.fallow/\n",
    "package.json": json({
      name: "sample-kit",
      private: true,
      type: "module",
      workspaces: ["packages/*"],
    }),
    ".fallowrc.json": json({
      audit: { gate: "all", deadCodeBaseline: recordedHits },
      typeAware: {
        enabled: true,
        projects: ["packages/shop/tsconfig.json"],
        require: "complete",
      },
    }),
    "docs/guide.md": "# Guide\n",
    "packages/shop/package.json": json({
      name: "shop",
      private: true,
      type: "module",
      main: "src/main.ts",
      dependencies: { "made-up-words": "1.0.0", words: "workspace:*" },
    }),
    "packages/shop/tsconfig.json": json({
      compilerOptions: {
        module: "preserve",
        strict: true,
        noEmit: true,
        types: ["made-up-words"],
      },
      include: ["src"],
    }),
    "packages/shop/src/main.ts": shopSource("greeting"),
    "packages/words/package.json": json({
      name: "words",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
    }),
    "packages/words/src/index.ts": 'export const word = "hi";\n',
  };
  writeFiles(root, files);
  const saved = Bun.spawnSync(
    [
      join(installed, ".bin/fallow"),
      "--type-aware",
      "--quiet",
      "--save-baseline",
      recordedHits,
    ],
    { cwd: root, env: { ...inherited(), ...gitEnv }, timeout: 20_000 },
  );
  if (!saved.success) throw new Error(saved.stderr.toString());
  commitIn(root, "base", {
    ...files,
    [recordedHits]: readFileSync(join(root, recordedHits), "utf8"),
  });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

async function gateStaged(root: string): Promise<Finished> {
  const env = { ...inherited(), ...gitEnv };
  return runFallowGate(["--staged"], root, () => undefined, env);
}

function stage(root: string, path: string, text: string): Promise<Finished> {
  writeFiles(root, { [path]: text });
  git(root, "add", "--", path);
  return gateStaged(root);
}

test(
  "in a pushed Workspace repository the staged gate reads each package's own node_modules",
  async () => {
    const root = pushedWorkspace();
    const guide = await stage(root, "docs/guide.md", "# Guide\n\nMore.\n");
    expect(guide.code, output(guide)).toBe(0);
    const clean = await stage(
      root,
      "packages/shop/src/main.ts",
      shopSource("greeting.toLowerCase()"),
    );
    expect(clean.code, output(clean)).toBe(0);
    const unused = await stage(
      root,
      "packages/shop/src/spare.ts",
      "export const spare = 1;\n",
    );
    expect(unused.code, output(unused)).toBe(1);
    expect(output(unused)).toContain("packages/shop/src/spare.ts");
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
    expect(
      readFileSync(
        join(root, "packages/shop/node_modules/made-up-words/index.js"),
        "utf8",
      ),
    ).toContain("hello");
  },
  processWatchdog(6),
);

test(
  "the staged gate refuses an import whose other half is in the working files but not staged",
  async () => {
    const root = pushedWorkspace();
    writeFiles(root, {
      "packages/words/package.json": json({
        name: "words",
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts", "./tally": "./src/tally.ts" },
      }),
      "packages/words/src/tally.ts": "export const tally = 1;\n",
    });
    const half = await stage(
      root,
      "packages/shop/src/main.ts",
      shopSource("greeting, tally", 'import { tally } from "words/tally";\n'),
    );
    expect(half.code, output(half)).toBe(1);
    expect(output(half)).toContain("words/tally");
    git(root, "add", "--", "packages/words");
    const whole = await gateStaged(root);
    expect(whole.code, output(whole)).toBe(0);
  },
  processWatchdog(6),
);
