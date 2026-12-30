import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { runCheckInProcessFunctions } from "../../../generated-repository/scripts/check-in-process-functions.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";

const folder = ownedFolders();

const tool = "export const tool = () => 1;\n";
const testRun = "export const run = () => 1;\nexport const stop = () => 2;\n";
const helper = "export const hold = () => 1;\n";
const onePackagePin = "export const pin = () => 1;\n";
const workspacePin = "export const pin = () => 2;\n";
const untested = "export const index = () => 1;\n";

const shipped: Readonly<Record<string, string>> = {
  "scripts/tool.ts": tool,
  "packages/test-support/src/test-run.ts": testRun,
  "packages/test-support/src/quiet-passing-tests.ts": helper,
};

function entryOf(content: string): string {
  const id = createHash("sha1")
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest("hex");
  return `100644 ${id.slice(0, 12)}`;
}

function templateSource(): {
  readonly root: string;
  readonly revision: string;
} {
  const root = folder("template-source-");
  initRepository(root);
  commitIn(root, "template", {
    "generated-repository/scripts/template-files.ts": helper,
    "generated-repository/scripts/tool.ts": tool,
    "generated-repository/scripts/pointer-skill-pin.ts": onePackagePin,
    "generated-repository/overlay/pointer-skill-pin.ts": workspacePin,
    "generated-repository/overlay/packages/test-support/src/test-run.ts":
      testRun,
    "generated-repository/overlay/packages/test-support/src/index.ts": untested,
    "tests/support/quiet-test-output.ts": helper,
  });
  git(root, "branch", "-M", "main");
  return { root, revision: git(root, "rev-parse", "HEAD") };
}

const surfaceOf = (files: Readonly<Record<string, string>>): string =>
  `${JSON.stringify({
    templateOwnedPaths: Object.fromEntries(
      Object.entries(files).map(([path, text]) => [path, entryOf(text)]),
    ),
  })}\n`;

const record = (file: string, found: number, hit: number): string =>
  `TN:\nSF:${file}\nFNF:${found}\nFNH:${hit}\nend_of_record\n`;

function upgraded(input: {
  readonly revision: string;
  readonly owned?: Readonly<Record<string, string>>;
  readonly working?: Readonly<Record<string, string>>;
  readonly coverage?: string;
  readonly layout?: { readonly kind: "workspace" };
}): { readonly root: string; readonly base: string } {
  const root = folder("template-upgraded-");
  initRepository(root);
  const owned = input.owned ?? shipped;
  const before = { "packages/test-support/src/test-run.ts": "export {};\n" };
  commitIn(root, "base", {
    ...before,
    "src/own.ts": "export const own = () => 1;\n",
    "public-surface.json": surfaceOf(before),
    ".template.json": `${JSON.stringify({ templateRevision: "0".repeat(40) })}\n`,
    "recorded-hits/in-process-functions.json": '{"files":{}}\n',
  });
  const base = git(root, "rev-parse", "HEAD");
  commitIn(root, "template upgrade", {
    ...owned,
    "public-surface.json": surfaceOf(owned),
    ".template.json": `${JSON.stringify({ templateRevision: input.revision, layout: input.layout })}\n`,
    ...input.working,
  });
  write(
    root,
    ".coverage/lcov.info",
    input.coverage ??
      `${record("src/own.ts", 1, 1)}${record("packages/test-support/src/test-run.ts", 2, 1)}`,
  );
  return { root, base };
}

function check(
  { root, base }: { readonly root: string; readonly base: string },
  source: string,
): { readonly code: number; readonly refusals: readonly string[] } {
  const chunks: string[] = [];
  const code = runCheckInProcessFunctions(["--base", base, "--root", root], {
    cwd: root,
    env: gitEnv,
    templateRepository: source,
    writeStderr: (text) => chunks.push(text),
  });
  return { code, refusals: chunks.join("").split("\n").filter(Boolean) };
}

const notTheTemplates = "it is not the file the template ships to this path";

describe("template-owned files a repository's own tests do not run", () => {
  test("a first Template upgrade with an empty recorded list passes when the template tests each file", () => {
    const template = templateSource();
    expect(
      check(upgraded({ revision: template.revision }), template.root),
    ).toEqual({ code: 0, refusals: [] });
  });

  test("an unrun function in the repository's own file is refused beside the template's files", () => {
    const template = templateSource();
    const repository = upgraded({
      revision: template.revision,
      working: {
        "src/own.ts":
          "export const own = () => 1;\nexport const unrun = () => 2;\n",
      },
      coverage: record("src/own.ts", 2, 1),
    });
    const result = check(repository, template.root);
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals).toHaveLength(1);
    expect(result.refusals[0]).toContain("src/own.ts has 1 unhit function(s)");
  });

  test("an edited template-owned file is refused", () => {
    const template = templateSource();
    const repository = upgraded({
      revision: template.revision,
      working: {
        "scripts/tool.ts": `${tool}export const unrun = () => 2;\n`,
      },
    });
    const result = check(repository, template.root);
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals).toHaveLength(1);
    expect(result.refusals[0]).toContain("scripts/tool.ts is absent");
    expect(result.refusals[0]).toContain(notTheTemplates);
  });

  test("a template-owned file edited together with its recorded hash is refused", () => {
    const template = templateSource();
    const repository = upgraded({
      revision: template.revision,
      owned: {
        ...shipped,
        "scripts/tool.ts": `${tool}export const unrun = () => 2;\n`,
      },
    });
    const result = check(repository, template.root);
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals).toHaveLength(1);
    expect(result.refusals[0]).toContain("scripts/tool.ts is absent");
    expect(result.refusals[0]).toContain(notTheTemplates);
  });

  test.each([
    ["scripts/tool.ts", helper],
    ["src/other.ts", tool],
  ])(
    "%s holding a different template file is refused, also with its recorded hash",
    (path, text) => {
      const template = templateSource();
      const result = check(
        upgraded({ revision: template.revision, owned: { [path]: text } }),
        template.root,
      );
      expect(result.code, result.refusals.join("\n")).toBe(1);
      expect(result.refusals).toHaveLength(1);
      expect(result.refusals[0]).toContain(`${path} is absent`);
      expect(result.refusals[0]).toContain(notTheTemplates);
    },
  );

  test.each([
    ["Workspace", { kind: "workspace" }, workspacePin, onePackagePin],
    ["one-package", undefined, onePackagePin, workspacePin],
  ] as const)(
    "a %s repository passes with its own layout's copy and is refused with the other layout's",
    (_name, layout, own, other) => {
      const template = templateSource();
      const { revision } = template;
      const holding = (pin: string) =>
        check(
          upgraded({
            revision,
            ...(layout === undefined ? {} : { layout }),
            owned: { "scripts/pointer-skill-pin.ts": pin },
          }),
          template.root,
        );
      expect(holding(own)).toEqual({ code: 0, refusals: [] });
      const refused = holding(other);
      expect(refused.code, refused.refusals.join("\n")).toBe(1);
      expect(refused.refusals[0]).toContain(notTheTemplates);
    },
  );

  test("a templateRevision from before the template judged its helpers is refused", () => {
    const template = templateSource();
    git(
      template.root,
      "rm",
      "--quiet",
      "generated-repository/scripts/template-files.ts",
    );
    git(template.root, "commit", "--quiet", "-m", "without the check");
    const result = check(
      upgraded({ revision: git(template.root, "rev-parse", "HEAD") }),
      template.root,
    );
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals[0]).toContain("that holds this check");
  });

  test("the template's file under another recorded hash is refused", () => {
    const template = templateSource();
    const repository = upgraded({
      revision: template.revision,
      working: {
        "public-surface.json": surfaceOf({
          ...shipped,
          "scripts/tool.ts": testRun,
        }),
      },
    });
    const result = check(repository, template.root);
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals).toHaveLength(1);
    expect(result.refusals[0]).toContain("scripts/tool.ts is absent");
  });

  test("a template-owned file whose mode changed is refused", () => {
    const template = templateSource();
    const repository = upgraded({ revision: template.revision });
    chmodSync(join(repository.root, "scripts/tool.ts"), 0o755);
    const result = check(repository, template.root);
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals[0]).toContain(notTheTemplates);
  });

  test("a file the template ships but does not test is refused", () => {
    const template = templateSource();
    const repository = upgraded({
      revision: template.revision,
      owned: { "packages/test-support/src/index.ts": untested },
    });
    const result = check(repository, template.root);
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals[0]).toContain(notTheTemplates);
  });

  test("a templateRevision that the template's main does not hold is refused", () => {
    const template = templateSource();
    git(template.root, "switch", "--quiet", "-c", "unmerged");
    commitIn(template.root, "unmerged", {
      "generated-repository/scripts/tool.ts": `${tool}export const unrun = () => 2;\n`,
    });
    const repository = upgraded({
      revision: git(template.root, "rev-parse", "HEAD"),
      owned: {
        "scripts/tool.ts": `${tool}export const unrun = () => 2;\n`,
      },
    });
    const result = check(repository, template.root);
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals[0]).toContain(
      "is not a commit on the template's main that holds this check",
    );
  });

  test("when the template cannot be reached the files are judged here, and a branch with nothing to refuse never asks", () => {
    const missing = join(folder("template-missing-"), "none");
    const revision = "1".repeat(40);
    const result = check(upgraded({ revision }), missing);
    expect(result.code, result.refusals.join("\n")).toBe(1);
    expect(result.refusals).toHaveLength(3);
    for (const refusal of result.refusals)
      expect(refusal).toContain("could not be asked");
    expect(
      check(
        upgraded({
          revision,
          coverage: Object.keys(shipped)
            .map((path) => record(path, 1, 1))
            .join(""),
        }),
        missing,
      ),
    ).toEqual({ code: 0, refusals: [] });
  });

  test("the template judges the helpers it ships from tests/support, and a generated repository's own tests/support stays out of scope", () => {
    const files = { "tests/support/quiet-test-output.ts": helper };
    const root = folder("template-helpers-");
    initRepository(root);
    commitIn(root, "base", { "README.md": "base\n" });
    const base = git(root, "rev-parse", "HEAD");
    commitIn(root, "helper", files);
    write(root, ".coverage/lcov.info", record("src/other.ts", 1, 1));
    const inTemplate = check({ root, base }, root);
    expect(inTemplate.code, inTemplate.refusals.join("\n")).toBe(1);
    expect(inTemplate.refusals[0]).toContain(
      "tests/support/quiet-test-output.ts is absent",
    );
    write(root, ".template.json", "{}\n");
    expect(check({ root, base }, root)).toEqual({ code: 0, refusals: [] });
  });
});
