import { describe, expect, test } from "bun:test";
import {
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runCheckInProcessFunctions } from "../../../generated-repository/scripts/check-in-process-functions.ts";
import {
  IN_PROCESS_FUNCTIONS_FILE,
  parseRecordedInProcessFunctions,
} from "../../../generated-repository/scripts/in-process-functions-report.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";

const folder = ownedFolders();
const report =
  "TN:\nSF:src/used.ts\nFNF:1\nFNH:1\nDA:1,1\nLF:1\nLH:1\nend_of_record\n";
const used = "export const used = (): number => 1;\n";

function gate(root: string, ...args: readonly string[]) {
  let stderr = "";
  const code = runCheckInProcessFunctions([...args, "--root", root], {
    cwd: root,
    env: gitEnv,
    writeStderr: (text) => {
      stderr += text;
    },
  });
  return { code, stderr };
}

function judge(
  files: Readonly<Record<string, string>>,
  prepare: (root: string) => void = () => {},
) {
  const root = folder("in-process-files-without-code-");
  initRepository(root);
  commitIn(root, "base", { "src/used.ts": used, "README.md": "base\n" });
  const base = git(root, "rev-parse", "HEAD");
  prepare(root);
  commitIn(root, "change", files);
  write(root, ".coverage/lcov.info", report);
  return gate(root, "--base", base);
}

const absent = (path: string) =>
  `check:in-process-functions: ${path} is absent from the coverage report`;

describe("a source file with only types", () => {
  test.each([
    [
      "packages/parts/src/connection.ts",
      'import type { Up } from "./up.ts";\nexport type Connection = Up | "down";\nexport interface Watch { readonly now: Connection }\n',
    ],
    [
      "src/view.tsx",
      "export type Props = { readonly title: string };\nexport declare const shown: Props;\n",
    ],
    [
      "src/header.ts",
      "// The cards a deck holds.\n\nexport interface Card { readonly id: string }\n",
    ],
    [
      "src/ending.ts",
      '/// <reference types="bun" />\n/** One card. */\nexport type Card = 1;\n\n// The end.\n',
    ],
    ["src/common.cts", "export type Card = 1;\n"],
    ["src/ambient.ts", "interface Card { readonly id: string }\n"],
    [
      "src/augment.mts",
      "declare global { interface Window { ready: boolean } }\nexport {};\n",
    ],
  ])("%s passes while absent from the report", (path, text) => {
    expect(judge({ [path]: text })).toEqual({ code: 0, stderr: "" });
  });

  test.each([
    ["a constant", "export const limit = 3;\n"],
    ["a constant it does not export", "const limit = 3;\n"],
    ["an enum", "export enum Mode { On }\n"],
    ["a const enum", "export const enum Mode { On }\n"],
    ["a side-effect import", 'import "./start.ts";\n'],
    ["an import that names nothing", 'import {} from "./start.ts";\n'],
    ["a value import", 'import { Up } from "./up.ts";\n'],
    ["a re-export of values", 'export * from "./up.ts";\n'],
    ["a namespace with a value", "export namespace N { export const a = 1 }\n"],
    ["a call marked pure", "/* @__PURE__ */ start(() => 1);\n"],
    [
      "an import whose names are all marked type",
      'import { type Up } from "./up.ts";\n',
    ],
    ["an import alias", "import Up = Names.Up;\n"],
    [
      "a macro import",
      'import { up } from "./up.ts" with { type: "macro" };\nup();\n',
    ],
    ["a bare value", "[1, () => 2];\n"],
    ["text that cannot be parsed", "export type = ;\n"],
  ])("a types file with %s is refused as absent", (_, extra) => {
    const path = "packages/parts/src/connection.ts";
    const run = judge({ [path]: `export type A = 1;\n${extra}` });
    expect(run.code, run.stderr).toBe(1);
    expect(run.stderr).toContain(absent(path));
  });

  test("a macro it names is not run while the file is judged", () => {
    const marker = join(folder("in-process-macro-"), "ran");
    const macro = join(folder("in-process-macro-"), "macro.ts");
    writeFileSync(
      macro,
      `import { writeFileSync } from "node:fs";\nexport function up() { writeFileSync(${JSON.stringify(marker)}, ""); return 1; }\n`,
    );
    const run = judge({
      "src/types.ts": `import { up } from ${JSON.stringify(macro)} with { type: "macro" };\nexport type A = 1;\nup();\n`,
    });
    expect(run.stderr).toContain(absent("src/types.ts"));
    expect(existsSync(marker)).toBe(false);
  });

  test("--record writes no entry for it, and still writes one for a file with code", () => {
    const root = folder("in-process-files-without-code-");
    initRepository(root);
    commitIn(root, "base", {
      "src/used.ts": used,
      "src/plain.ts": "export const plain = () => 1;\n",
      "src/types.ts": "export type A = 1;\n",
    });
    write(root, ".coverage/lcov.info", report);
    const run = gate(root, "--record");
    expect(run.code, run.stderr).toBe(0);
    const recorded = parseRecordedInProcessFunctions(
      readFileSync(join(root, IN_PROCESS_FUNCTIONS_FILE), "utf8"),
      IN_PROCESS_FUNCTIONS_FILE,
    );
    expect(recorded.kind === "ok" && [...recorded.files.keys()]).toEqual([
      "src/plain.ts",
    ]);
  });

  test("an ordinary untested file and a JavaScript file with no code are still refused", () => {
    const run = judge({
      "packages/parts/src/plain.ts": "export const plain = () => 1;\n",
      "src/empty.js": "// nothing\n",
    });
    expect(run.code, run.stderr).toBe(1);
    expect(run.stderr).toContain(absent("packages/parts/src/plain.ts"));
    expect(run.stderr).toContain(absent("src/empty.js"));
  });
});

describe("a Storybook story", () => {
  const story = "packages/parts/src/button.stories.tsx";
  const storyText = "export const Shown = () => <button />;\n";
  const imported = (importer: string, path = story) =>
    `check:in-process-functions: ${importer} imports the story ${path}`;

  test("passes while absent from the report, and may import another story", () => {
    const other = "packages/parts/src/card.stories.ts";
    const run = judge({
      [story]: storyText,
      [other]: 'export { Shown } from "./button.stories.tsx";\n',
    });
    expect(run).toEqual({ code: 0, stderr: "" });
  });

  test("a file whose name only holds the word stories is still judged", () => {
    const path = "packages/parts/src/stories.ts";
    const run = judge({ [path]: "export const list = () => [];\n" });
    expect(run.stderr).toContain(absent(path));
  });

  test.each([
    [
      "a static import",
      'import { Shown } from "./button.stories.tsx";\nShown;',
    ],
    ["no file extension", 'import { Shown } from "./button.stories";\nShown;'],
    ["a re-export", 'export { Shown } from "./button.stories.tsx";'],
    [
      "a dynamic import",
      'export const load = () => import("./button.stories");',
    ],
    ["require", 'export const story = require("./button.stories.tsx");'],
    ["a query", 'import "./button.stories.tsx?raw";'],
    [
      "text that cannot be parsed",
      'import { Shown } from "./button.stories.tsx";\nexport const = ;',
    ],
  ])("is refused when product code reaches it through %s", (_, text) => {
    const importer = "packages/parts/src/button.ts";
    const run = judge({ [story]: storyText, [importer]: `${text}\n` });
    expect(run.code, run.stderr).toBe(1);
    expect(run.stderr).toContain(imported(importer));
  });

  test("is refused when product code reaches it through a package name or a link", () => {
    const run = judge(
      {
        [story]: storyText,
        "packages/parts/package.json": `${JSON.stringify({ name: "parts", exports: { "./button": "./src/button.stories.tsx" } })}\n`,
        "packages/parts/src/named.ts": 'export * from "parts/button";\n',
        "packages/parts/src/linked.ts": 'export * from "./link.tsx";\n',
      },
      (root) => {
        write(root, "packages/parts/src/.keep", "");
        symlinkSync(
          "button.stories.tsx",
          join(root, "packages/parts/src/link.tsx"),
        );
      },
    );
    expect(run.code, run.stderr).toBe(1);
    expect(run.stderr).toContain(imported("packages/parts/src/named.ts"));
    expect(run.stderr).toContain(imported("packages/parts/src/linked.ts"));
  });

  test("is refused when only a file outside the scope imports it, tracked or new, with a report present", () => {
    const importer = 'import "../../packages/parts/src/button.stories.tsx";\n';
    const run = judge(
      { [story]: storyText, "apps/shop/main.jsx": importer },
      (root) => {
        write(root, "apps/shop/new.ts", importer);
      },
    );
    expect(run.code, run.stderr).toBe(1);
    expect(run.stderr.trimEnd().split("\n")).toHaveLength(2);
    expect(run.stderr).toContain(imported("apps/shop/main.jsx"));
    expect(run.stderr).toContain(imported("apps/shop/new.ts"));
  });

  test("a file that is not UTF-8 is refused only when the change touched it, and the rest is still judged", () => {
    const latin1 = new Uint8Array([0x2f, 0x2f, 0xe9, 0x0a]);
    const root = folder("in-process-story-unreadable-");
    initRepository(root);
    write(root, "public/old.js", "");
    writeFileSync(join(root, "public/old.js"), latin1);
    git(root, "add", "public/old.js");
    commitIn(root, "base", { [story]: storyText, "src/used.ts": used });
    const base = git(root, "rev-parse", "HEAD");
    write(root, "public/new.js", "");
    writeFileSync(join(root, "public/new.js"), latin1);
    git(root, "add", "public/new.js");
    commitIn(root, "change", {
      "src/plain.ts": "export const plain = () => 1;\n",
    });
    write(root, ".coverage/lcov.info", report);
    const run = gate(root, "--base", base);
    expect(run.code, run.stderr).toBe(1);
    expect(run.stderr).not.toContain("public/old.js");
    expect(run.stderr).toContain(
      "check:in-process-functions: public/new.js changed and cannot be read, so this check cannot tell whether it imports a story (reason: not-utf8).",
    );
    expect(run.stderr).toContain(absent("src/plain.ts"));
  });

  test("is refused when an unchanged file outside the scope imports it, even with no report", () => {
    const root = folder("in-process-story-outside-");
    initRepository(root);
    commitIn(root, "base", {
      [story]: storyText,
      "apps/shop/main.jsx":
        'import { Shown } from "../../packages/parts/src/button.stories.tsx";\nShown;\n',
      "apps/shop/types.ts":
        'import type { Shown } from "../../packages/parts/src/button.stories.tsx";\nexport type S = typeof Shown;\n',
      "apps/shop/gone.ts":
        'import "../../packages/parts/src/button.stories.tsx";\n',
    });
    rmSync(join(root, "apps/shop/gone.ts"));
    const { code, stderr } = gate(
      root,
      "--base",
      git(root, "rev-parse", "HEAD"),
    );
    expect(code, stderr).toBe(1);
    expect(stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(stderr).toContain(imported("apps/shop/main.jsx"));
    expect(stderr).toContain(
      `Repair: move the code apps/shop/main.jsx needs out of ${story} into a file that is not a story, and import that file, then run bun run check:in-process-functions again.`,
    );
  });
});
