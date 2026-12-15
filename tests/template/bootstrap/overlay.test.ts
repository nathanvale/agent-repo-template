import { describe, expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  bootstrapEntryPath,
  OVERLAY_FOLDER,
  overlayTargetOf,
  PATH_MAP,
  workspacePathOf,
} from "../../../src/shared/recipe.ts";
import {
  ROOT,
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runCommand,
} from "../../support/bootstrap-cli-fixture.ts";
import { gitEnv } from "../../support/git-fixture.ts";
import { siblingKernel } from "../../support/kernel-sibling.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { cloneTemplateAtHead } from "../../support/template-upgrade-fixture.ts";

const temporaryRoot = bootstrapCliFixture();

type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

function generatedJson(seed: number, count: number): Json[] {
  let state = seed;
  const next = (bound: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor(state / 65_536) % bound;
  };
  const word = () => "packages/demo-".repeat(next(4)) + "x".repeat(next(9));
  const value = (depth: number): Json => {
    const kind = next(depth > 2 ? 3 : 6);
    if (kind === 0) return word();
    if (kind === 1) return next(1_000);
    if (kind === 2) return next(2) === 0;
    if (kind === 3)
      return Array.from({ length: next(6) }, () =>
        next(5) === 0 ? value(depth + 1) : word(),
      );
    return Object.fromEntries(
      Array.from({ length: next(5) }, (_, index) => [
        `${word()}${index}`,
        value(depth + 1),
      ]),
    );
  };
  return Array.from({ length: count }, () => value(0));
}

function json(root: string, path: string): unknown {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

function keysOf(value: unknown): string[] {
  return typeof value === "object" && value !== null ? Object.keys(value) : [];
}

function field(value: unknown, ...keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (current, key) => Reflect.get(Object(current), key),
    value,
  );
}

async function bootstrapped(name: string, ...options: readonly string[]) {
  const destination = join(temporaryRoot(), name);
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/spec",
      ...options,
      "--json",
    ),
    `bootstrap ${name}`,
  );
  return destination;
}

async function bootstrappedFromChangedTemplate(
  change: (templateClone: string) => void,
): Promise<{
  readonly destination: string;
  readonly exit: number;
  readonly error: unknown;
}> {
  const { templateClone } = cloneTemplateAtHead(() => temporaryRoot());
  change(templateClone);
  const destination = join(temporaryRoot(), "workspace-app");
  const run = await spawnBounded(
    [
      process.execPath,
      "run",
      bootstrapEntryPath(templateClone),
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/spec",
      "--front-door-package",
      "packages/demo",
      "--json",
    ],
    {
      cwd: templateClone,
      env: { ...process.env, ...gitEnv, KERNEL_REPOSITORY: siblingKernel() },
      processGroup: true,
    },
  );
  return {
    destination,
    exit: run.exit,
    error: run.exit === 0 ? undefined : field(JSON.parse(run.stderr), "error"),
  };
}

function filesUnder(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
}

describe("the Overlay's JSON key overlay", () => {
  test(
    "merges keys by JSON Merge Patch: the recipe's keys keep their order, new keys go last, null deletes and arrays replace",
    async () => {
      const onePackage = json(
        await bootstrapped("one-package-app"),
        "package.json",
      );
      const workspace = await bootstrapped(
        "workspace-app",
        "--front-door-package",
        "packages/demo",
      );
      const keys = json(join(ROOT, OVERLAY_FOLDER), "package.json");
      const root = json(workspace, "package.json");
      const recipeKeys = keysOf(onePackage);
      expect({
        recipeKeysFirst: keysOf(root).slice(0, recipeKeys.length),
        recipeTest: typeof field(onePackage, "scripts", "test"),
        deletedTest: field(root, "scripts", "test"),
        quickTest: field(root, "scripts", "test:quick"),
        include: field(json(workspace, "tsconfig.json"), "include"),
      }).toEqual({
        recipeKeysFirst: recipeKeys,
        recipeTest: "string",
        deletedTest: undefined,
        quickTest: field(keys, "scripts", "test:quick"),
        include: field(
          json(join(ROOT, OVERLAY_FOLDER), "tsconfig.json"),
          "include",
        ),
      });
    },
    processWatchdog(2),
  );

  test(
    "prints the JSON files it merges keys into the way the generated repository's Biome formats them, over generated keys",
    async () => {
      const probes = (seed: number) =>
        Object.fromEntries(
          generatedJson(seed, 150).map((value, index) => [
            `probe${index}`,
            value,
          ]),
        );
      const built = await bootstrappedFromChangedTemplate((templateClone) => {
        for (const [path, seed] of [
          ["package.json", 326],
          ["tsconfig.json", 327],
        ] as const) {
          const overlayFile = join(templateClone, OVERLAY_FOLDER, path);
          writeFileSync(
            overlayFile,
            JSON.stringify({
              ...Object(json(join(templateClone, OVERLAY_FOLDER), path)),
              generatedProbe: probes(seed),
            }),
          );
        }
      });
      expect({ exit: built.exit, error: built.error }).toEqual({
        exit: 0,
        error: undefined,
      });
      const formatted = await runCommand(built.destination, [
        join(ROOT, "node_modules/.bin/biome"),
        "format",
        `--config-path=${join(built.destination, "biome.json")}`,
        "--vcs-enabled=false",
        "--max-diagnostics=3",
        "package.json",
        "tsconfig.json",
      ]);
      expect({
        probed: keysOf(
          field(json(built.destination, "package.json"), "generatedProbe"),
        ).length,
        exitCode: formatted.exitCode,
        output:
          formatted.exitCode === 0
            ? ""
            : `${formatted.stdout}${formatted.stderr}`,
      }).toEqual({ probed: 150, exitCode: 0, output: "" });
    },
    processWatchdog(3),
  );
});

describe("the Overlay target of an Overlay path", () => {
  test("is overlayTargetOf, not workspacePathOf: hosted-check.yml goes to .github/workflows/ci.yml, check-test-counts.ts and pointer-skill-pin.ts to scripts/, and Front door package files go to the Front door package", () => {
    const overlay = filesUnder(join(ROOT, OVERLAY_FOLDER)).toSorted();
    const hostedCheck = ".github/workflows/hosted-check.yml";
    const scriptFiles = ["check-test-counts.ts", "pointer-skill-pin.ts"];
    expect(overlay).toContain(hostedCheck);
    expect(scriptFiles.filter((path) => !overlay.includes(path))).toEqual([]);
    expect({
      targets: overlay.map((path) => overlayTargetOf(path, "packages/demo")),
      workspacePath: workspacePathOf(hostedCheck, "packages/demo"),
    }).toEqual({
      targets: overlay.map((path) =>
        path === hostedCheck
          ? ".github/workflows/ci.yml"
          : scriptFiles.includes(path)
            ? `scripts/${path}`
            : path.replace(/^packages\/front-door-package\//, "packages/demo/"),
      ),
      workspacePath: hostedCheck,
    });
  });
});

describe("the Path map and the Overlay in a Bootstrap", () => {
  test(
    "moves every Path map path the one-package recipe writes, and writes every Overlay file at its workspace path",
    async () => {
      const onePackage = await bootstrapped("one-package-app");
      const workspace = await bootstrapped(
        "workspace-app",
        "--front-door-package",
        "packages/demo",
      );
      const sources = [...PATH_MAP.keys()];
      const overlay = filesUnder(join(ROOT, OVERLAY_FOLDER)).map((path) =>
        overlayTargetOf(path, "packages/demo"),
      );
      expect(sources).not.toEqual([]);
      expect(overlay.length).toBeGreaterThan(20);
      expect({
        writtenByOnePackage: sources.filter((path) =>
          existsSync(join(onePackage, path)),
        ),
        leftInWorkspace: sources.filter((path) =>
          existsSync(join(workspace, path)),
        ),
        missingFromWorkspace: [
          ...sources.map((path) => workspacePathOf(path, "packages/demo")),
          ...overlay,
        ].filter((path) => !existsSync(join(workspace, path))),
        standIn: existsSync(join(workspace, "packages/front-door-package")),
      }).toEqual({
        writtenByOnePackage: sources,
        leftInWorkspace: [],
        missingFromWorkspace: [],
        standIn: false,
      });
    },
    processWatchdog(2),
  );
});

const copyDifferences: ReadonlyMap<
  string,
  readonly (readonly [string, string])[]
> = new Map([
  [
    "tests/changeset-action.test.ts",
    [
      [
        'const repoRoot = resolve(import.meta.dir, "..");',
        "const repoRoot = repositoryRoot();",
      ],
    ],
  ],
  [
    "tests/entry-files.test.ts",
    [
      [
        'const root = resolve(import.meta.dir, "..");',
        "const root = repositoryRoot();",
      ],
    ],
  ],
  [
    "tests/pointer-skills.test.ts",
    [
      [
        'const root = join(import.meta.dir, "..");',
        "const root = repositoryRoot();",
      ],
    ],
  ],
  [
    "scripts/test-run.ts",
    [
      [
        "Repair: make temporary files under os.tmpdir() (testFolder in tests/support/test-folder.ts)",
        "Repair: make temporary files under os.tmpdir() (testFolder from @repo/test-support, in packages/test-support/tests/support/test-folder.ts)",
      ],
      [
        'bun test did not load tests/support/test-run-folder.ts, so plain bun test is unguarded and a killed test run would leave its folder behind. Repair: add preload = ["./tests/support/test-run-folder.ts"] under [test] in bunfig.toml.',
        'bun test did not load packages/test-support/src/test-run-folder.ts, so plain bun test is unguarded and a killed test run would leave its folder behind. Repair: add preload = ["@repo/test-support/preload"] under [test] in the package\'s bunfig.toml.',
      ],
      [
        "run bun run test again from the repository root; if the same error returns",
        "run bun run test:quick from the repository root to rerun every package's tests through Turborepo; if the same error returns",
      ],
    ],
  ],
  [
    "tests/support/test-run-folder.ts",
    [
      [
        "bun test started without scripts/test-run.ts in a package script under CI, so its tests and their children would write to the system temp folder. Repair: make the test script bun scripts/test-run.ts, and pass test paths and bun test options after it.",
        "bun test started without the test-run command of packages/test-support in a package script under CI, so its tests and their children would write to the system temp folder. Repair: make the package's test script test-run tests, and pass test paths and bun test options after it.",
      ],
      [
        "Warning: bun test started without scripts/test-run.ts, so child processes can write outside a test run folder, into the system temp folder. bun run test is the guarded route.",
        "Warning: bun test started without the test-run command of packages/test-support, so child processes can write outside a test run folder, into the system temp folder. bun run test in a package, or bun run test:quick at the root, is the guarded route.",
      ],
    ],
  ],
]);

function withoutImports(text: string): string {
  return text.replace(/^import [^;]*;\n/gms, "");
}

describe("the Overlay's copies of Path map files", () => {
  test(
    "match the one-package file they replace apart from their imports and the differences listed here, and every file listed here has an Overlay copy",
    async () => {
      const onePackage = await bootstrapped("same-app");
      const workspace = await bootstrapped(
        "same-app",
        "--front-door-package",
        "packages/demo",
      );
      const overlay = new Set(filesUnder(join(ROOT, OVERLAY_FOLDER)));
      const copies = [...PATH_MAP].filter(([, target]) => overlay.has(target));
      expect(copies.length).toBeGreaterThan(5);
      expect(
        [...copyDifferences.keys()].filter(
          (source) => !copies.some(([copied]) => copied === source),
        ),
      ).toEqual([]);
      expect(
        copies.flatMap(([source, target]) => {
          const expected = (copyDifferences.get(source) ?? []).reduce(
            (text, [before, after]) => text.replace(before, after),
            withoutImports(readFileSync(join(onePackage, source), "utf8")),
          );
          const copy = withoutImports(
            readFileSync(
              join(workspace, overlayTargetOf(target, "packages/demo")),
              "utf8",
            ),
          );
          return copy === expected ? [] : [`${target} differs from ${source}`];
        }),
      ).toEqual([]);
    },
    processWatchdog(2),
  );
});

describe("Overlay refusals", () => {
  test(
    "refuses with recipe_source_missing and writes nothing when the template has no Overlay folder",
    async () => {
      const built = await bootstrappedFromChangedTemplate((templateClone) => {
        rmSync(join(templateClone, OVERLAY_FOLDER), {
          force: true,
          recursive: true,
        });
      });
      expect({
        exit: built.exit,
        code: field(built.error, "code"),
        message: field(built.error, "message"),
        written: existsSync(built.destination),
        leftBeside: readdirSync(dirname(built.destination)),
      }).toEqual({
        exit: 1,
        code: "recipe_source_missing",
        message: `recipe folder is missing: ${OVERLAY_FOLDER}`,
        written: false,
        leftBeside: [],
      });
    },
    processWatchdog(2),
  );

  test(
    "refuses with path_map_source_missing and writes nothing when the one-package recipe did not write a Path map source",
    async () => {
      const built = await bootstrappedFromChangedTemplate((templateClone) => {
        const recipe = join(templateClone, "src/shared/recipe.ts");
        const opening =
          "export const PATH_MAP: ReadonlyMap<string, string> = new Map([";
        writeFileSync(
          recipe,
          readFileSync(recipe, "utf8").replace(
            opening,
            `${opening}\n  ["scripts/no-such-file.ts", "packages/repository-checks/src/no-such-file.ts"],`,
          ),
        );
      });
      expect({
        exit: built.exit,
        code: field(built.error, "code"),
        message: field(built.error, "message"),
        written: existsSync(built.destination),
        leftBeside: readdirSync(dirname(built.destination)),
      }).toEqual({
        exit: 1,
        code: "path_map_source_missing",
        message:
          "the Path map moves scripts/no-such-file.ts, but the one-package recipe did not write it",
        written: false,
        leftBeside: [],
      });
    },
    processWatchdog(2),
  );

  test(
    "refuses with overlay_json_invalid and writes nothing when an Overlay JSON file it merges keys into is not JSON",
    async () => {
      const built = await bootstrappedFromChangedTemplate((templateClone) => {
        writeFileSync(
          join(templateClone, OVERLAY_FOLDER, "tsconfig.json"),
          "{not json\n",
        );
      });
      expect({
        exit: built.exit,
        code: field(built.error, "code"),
        message: field(built.error, "message"),
        written: existsSync(built.destination),
        leftBeside: readdirSync(dirname(built.destination)),
      }).toEqual({
        exit: 1,
        code: "overlay_json_invalid",
        message: `${OVERLAY_FOLDER}/tsconfig.json is not valid JSON, so the Overlay cannot merge its keys`,
        written: false,
        leftBeside: [],
      });
    },
    processWatchdog(2),
  );
});
