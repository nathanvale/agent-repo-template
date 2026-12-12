import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { OVERLAY_FOLDER } from "../../../src/shared/recipe.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();

const EXTENDS_MARKER = "$TURBO_EXTENDS$";
const PACKAGE_SPECIFIERS: readonly string[] = ["catalog:", "workspace:*"];
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

type Checked = {
  readonly files: readonly string[];
  readonly problems: readonly string[];
};

function entriesOf(value: unknown): [string, unknown][] {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.entries(value)
    : [];
}

function packageFiles(overlay: string, name: string): string[] {
  return readdirSync(join(overlay, "packages"), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name === name)
    .map((entry) => relative(overlay, join(entry.parentPath, entry.name)))
    .toSorted();
}

function parsed(
  overlay: string,
  path: string,
  parse: (text: string) => unknown,
): { readonly value: unknown } | { readonly problem: string } {
  try {
    return { value: parse(readFileSync(join(overlay, path), "utf8")) };
  } catch (error) {
    return {
      problem: `${OVERLAY_FOLDER}/${path} cannot be parsed (${error instanceof Error ? error.message : String(error)}), so its rules cannot be checked. Repair: fix its syntax.`,
    };
  }
}

function manifestProblems(path: string, manifest: unknown): string[] {
  return DEPENDENCY_FIELDS.flatMap((field) =>
    entriesOf(Reflect.get(Object(manifest), field)).flatMap(([name, spec]) =>
      typeof spec === "string" && PACKAGE_SPECIFIERS.includes(spec)
        ? []
        : [
            `${OVERLAY_FOLDER}/${path} gives ${name} the specifier ${JSON.stringify(spec)} in ${field}, but a Workspace package may hold only "catalog:" or "workspace:*". Repair: pin the version in the root package.json catalog and write "catalog:" here.`,
          ],
    ),
  );
}

function packageConfigurationProblems(
  path: string,
  configuration: unknown,
): string[] {
  return entriesOf(Reflect.get(Object(configuration), "tasks")).flatMap(
    ([task, body]) =>
      entriesOf(body).flatMap(([field, value]) =>
        Array.isArray(value) && value[0] !== EXTENDS_MARKER
          ? [
              `${OVERLAY_FOLDER}/${path} task ${task} has ${field} without "${EXTENDS_MARKER}" first, so it replaces the root turbo.json's ${field}. Repair: put "${EXTENDS_MARKER}" first in ${field}.`,
            ]
          : [],
      ),
  );
}

function bunfigProblems(path: string, settings: unknown): string[] {
  return entriesOf(settings)
    .filter(([section]) => section !== "test" && section !== "env")
    .map(
      ([section]) =>
        `${OVERLAY_FOLDER}/${path} holds ${section} outside [test], but a package bunfig.toml holds only env and [test] settings, and install settings stay in the root bunfig.toml. Repair: move ${section} into the root bunfig.toml.`,
    );
}

const RULES: readonly {
  readonly file: string;
  readonly parse: (text: string) => unknown;
  readonly problems: (path: string, value: unknown) => string[];
}[] = [
  { file: "package.json", parse: JSON.parse, problems: manifestProblems },
  {
    file: "turbo.json",
    parse: JSON.parse,
    problems: packageConfigurationProblems,
  },
  { file: "bunfig.toml", parse: Bun.TOML.parse, problems: bunfigProblems },
];

function overlayRuleProblems(overlay: string): Checked {
  const files = RULES.flatMap(({ file }) => packageFiles(overlay, file));
  const problems = RULES.flatMap(({ file, parse, problems: rule }) =>
    packageFiles(overlay, file).flatMap((path) => {
      const read = parsed(overlay, path, parse);
      return "problem" in read ? [read.problem] : rule(path, read.value);
    }),
  );
  return { files: files.toSorted(), problems };
}

function overlayWith(files: Record<string, string>): string {
  const overlay = folder("overlay-rules-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(overlay, path)), { recursive: true });
    writeFileSync(join(overlay, path), text);
  }
  return overlay;
}

const DEMO = "packages/demo";

function demoProblems(file: string, text: string): readonly string[] {
  return overlayRuleProblems(overlayWith({ [`${DEMO}/${file}`]: text }))
    .problems;
}

const generatedSpecifiers: readonly string[] = [
  "1.0.1",
  "^1.2.3",
  "~0.4.0",
  ">=2 <3",
  "*",
  "latest",
  "next",
  "npm:@changesets/read@1.0.1",
  "github:nathanvale/agent-cli-kernel#0123456",
  "git+https://example.test/repo.git",
  "file:../test-support",
  "link:../test-support",
  "workspace:^",
  "workspace:~",
  "workspace:",
  "workspace:* ",
  " catalog:",
  "catalog:named",
  "Catalog:",
  "",
  "catalog:",
  "workspace:*",
];

describe("the Overlay's package files", () => {
  test("hold only catalog: and workspace:* specifiers, $TURBO_EXTENDS$ first in every task array, and only [test] in bunfig.toml", () => {
    expect(overlayRuleProblems(join(ROOT, OVERLAY_FOLDER))).toEqual({
      files: [
        "packages/front-door-package/bunfig.toml",
        "packages/front-door-package/package.json",
        "packages/front-door-package/turbo.json",
        "packages/repository-checks/bunfig.toml",
        "packages/repository-checks/package.json",
        "packages/repository-checks/turbo.json",
        "packages/test-support/package.json",
      ],
      problems: [],
    });
  });
});

describe("the Overlay rule for package manifests", () => {
  test.each(
    DEPENDENCY_FIELDS.flatMap((field) =>
      generatedSpecifiers.map((spec) => [field, spec] as const),
    ),
  )("in %p refuses %p unless it is catalog: or workspace:*", (field, spec) => {
    const allowed = spec === "catalog:" || spec === "workspace:*";
    expect(
      demoProblems(
        "package.json",
        JSON.stringify({ name: "@repo/demo", [field]: { kit: spec } }),
      ),
    ).toEqual(
      allowed
        ? []
        : [
            `${OVERLAY_FOLDER}/${DEMO}/package.json gives kit the specifier ${JSON.stringify(spec)} in ${field}, but a Workspace package may hold only "catalog:" or "workspace:*". Repair: pin the version in the root package.json catalog and write "catalog:" here.`,
          ],
    );
  });
});

const TASK_ARRAY_FIELDS = [
  "dependsOn",
  "env",
  "inputs",
  "outputs",
  "passThroughEnv",
  "tags",
  "with",
] as const;

const generatedArrays: readonly (readonly string[])[] = [
  [],
  ["$TURBO_EXTENDS$"],
  ["$TURBO_EXTENDS$", "^build"],
  ["dist/**"],
  ["dist/**", "$TURBO_EXTENDS$"],
  ["$turbo_extends$", "dist/**"],
  [" $TURBO_EXTENDS$"],
];

describe("the Overlay rule for package turbo.json files", () => {
  test.each(
    TASK_ARRAY_FIELDS.flatMap((field) =>
      generatedArrays.map((items) => [field, items] as const),
    ),
  )(
    "task field %p holding %p passes only with $TURBO_EXTENDS$ first",
    (field, items) => {
      const marked = items[0] === "$TURBO_EXTENDS$";
      expect(
        demoProblems(
          "turbo.json",
          JSON.stringify({
            extends: ["//"],
            tags: ["helper"],
            tasks: { test: { cache: true, [field]: items } },
          }),
        ),
      ).toEqual(
        marked
          ? []
          : [
              `${OVERLAY_FOLDER}/${DEMO}/turbo.json task test has ${field} without "$TURBO_EXTENDS$" first, so it replaces the root turbo.json's ${field}. Repair: put "$TURBO_EXTENDS$" first in ${field}.`,
            ],
      );
    },
  );
});

describe("the Overlay rule for package bunfig.toml files", () => {
  test.each<[string, readonly string[]]>([
    ["[test]\npreload = []\n", []],
    ['[test]\ncoverage = true\n\n[test.reporter]\njunit = "a.xml"\n', []],
    ["", []],
    ["env = false\n\n[test]\ncoverage = true\n", []],
    ['[install]\nauto = "disable"\n', ["install"]],
    ['[install.scopes]\nrepo = "https://example.test"\n', ["install"]],
    ["[run]\nbun = true\n", ["run"]],
    ["telemetry = false\n\n[test]\ncoverage = true\n", ["telemetry"]],
    [
      '[test]\ncoverage = true\n\n[install]\nminimumReleaseAge = "1d"\n',
      ["install"],
    ],
  ])("%p is refused for exactly %p", (text, sections) => {
    expect(demoProblems("bunfig.toml", text)).toEqual(
      sections.map(
        (section) =>
          `${OVERLAY_FOLDER}/${DEMO}/bunfig.toml holds ${section} outside [test], but a package bunfig.toml holds only env and [test] settings, and install settings stay in the root bunfig.toml. Repair: move ${section} into the root bunfig.toml.`,
      ),
    );
  });
});

describe("the Overlay rules on files they cannot parse", () => {
  test.each([
    ["package.json", "{not json"],
    ["turbo.json", "{not json"],
    ["bunfig.toml", "[test\n"],
  ])("refuse %p that does not parse, naming it", (file, text) => {
    const problems = demoProblems(file, text);
    expect(problems.length).toBe(1);
    expect(problems[0]).toStartWith(
      `${OVERLAY_FOLDER}/${DEMO}/${basename(file)} cannot be parsed (`,
    );
    expect(problems[0]).toEndWith(
      "), so its rules cannot be checked. Repair: fix its syntax.",
    );
  });
});
