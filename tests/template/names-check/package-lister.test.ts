import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withoutRepositoryLocation } from "../../../scripts/git-environment.ts";
import {
  isWorkspaceRepository,
  listWorkspacePackages,
} from "../../../scripts/package-lister.ts";
import { startChild } from "../../../scripts/process-runner.ts";
import { testFolder } from "../../support/test-folder.ts";

const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const roots = ["packages", "tools", "apps"] as const;
const packageNames = [
  "alpha",
  "beta",
  "demo",
  "demo-fixture",
  "helper-fixture",
] as const;

type GeneratedPatterns = {
  readonly rawPatterns: readonly string[];
  readonly includedRoots: ReadonlySet<string>;
  readonly literalFolders: ReadonlySet<string>;
  readonly excludedFolders: ReadonlySet<string>;
  readonly excludedFixtureRoots: ReadonlySet<string>;
};

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function pick<T>(next: () => number, items: readonly T[]): T {
  const index = Math.floor(next() * items.length);
  const chosen = items[index];
  if (chosen === undefined) throw new Error("empty pick list");
  return chosen;
}

function shuffleInPlace(next: () => number, items: string[]): void {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    const current = items[i];
    const other = items[j];
    if (current !== undefined && other !== undefined) {
      items[i] = other;
      items[j] = current;
    }
  }
}

function generateTrackedWorkspace(next: () => number): {
  readonly tracked: readonly string[];
  readonly trackedWithManifest: ReadonlySet<string>;
} {
  const tracked: string[] = ["package.json"];
  const trackedWithManifest = new Set<string>();
  for (const root of roots) {
    for (const name of packageNames) {
      const folder = `${root}/${name}`;
      const roll = next();
      if (roll < 0.45) {
        tracked.push(`${folder}/package.json`, `${folder}/src/index.ts`);
        trackedWithManifest.add(folder);
      } else if (roll < 0.75) {
        tracked.push(`${folder}/src/index.ts`);
      }
    }
  }
  return { tracked, trackedWithManifest };
}

function decorateLiteral(next: () => number, folder: string): string {
  const roll = next();
  if (roll < 0.25) return `./${folder}/`;
  if (roll < 0.5) return `./${folder}`;
  return folder;
}

function generateWorkspacePatterns(next: () => number): GeneratedPatterns {
  const includedRoots = new Set<string>();
  const literalFolders = new Set<string>();
  const excludedFolders = new Set<string>();
  const excludedFixtureRoots = new Set<string>();
  const rawPatterns: string[] = [];

  for (const root of roots) {
    if (next() < 0.6) {
      includedRoots.add(root);
      rawPatterns.push(next() < 0.3 ? `./${root}/*/` : `${root}/*`);
    }
    if (next() < 0.35) {
      excludedFixtureRoots.add(root);
      rawPatterns.push(`!${root}/*-fixture`);
    }
  }

  for (let i = 0; i < 3; i += 1) {
    const folder = `${pick(next, roots)}/${pick(next, packageNames)}`;
    if (next() < 0.5) {
      literalFolders.add(folder);
      rawPatterns.push(decorateLiteral(next, folder));
    }
    if (next() < 0.5) {
      excludedFolders.add(folder);
      rawPatterns.push(`!${folder}`);
    }
  }

  shuffleInPlace(next, rawPatterns);
  return {
    rawPatterns,
    includedRoots,
    literalFolders,
    excludedFolders,
    excludedFixtureRoots,
  };
}

function expectedPackages(
  trackedWithManifest: ReadonlySet<string>,
  generated: GeneratedPatterns,
): string[] {
  return [...trackedWithManifest]
    .filter((folder) => {
      if (generated.literalFolders.has(folder)) return true;
      const [root = "", name = ""] = folder.split("/");
      if (!generated.includedRoots.has(root)) return false;
      if (generated.excludedFolders.has(folder)) return false;
      return !(
        generated.excludedFixtureRoots.has(root) && name.endsWith("-fixture")
      );
    })
    .sort();
}

test("PL.a ! exclusions drop glob-matched packages while keeping literal paths and non-excluded packages", () => {
  const tracked = [
    "package.json",
    "packages/alpha/package.json",
    "packages/beta/package.json",
    "packages/excluded/package.json",
    "tools/helper/package.json",
  ];
  const arrayResult = listWorkspacePackages(
    {
      workspaces: [
        "packages/*",
        "!packages/beta",
        "!packages/excluded",
        "packages/excluded",
        "tools/*",
      ],
    },
    tracked,
  );
  const objectResult = listWorkspacePackages(
    {
      workspaces: {
        packages: [
          "packages/excluded",
          "!packages/excluded",
          "!packages/beta",
          "packages/*",
          "tools/*",
        ],
      },
    },
    tracked,
  );
  expect(arrayResult).toEqual([
    "packages/alpha",
    "packages/excluded",
    "tools/helper",
  ]);
  expect(objectResult).toEqual(arrayResult);
  expect(isWorkspaceRepository(arrayResult)).toBe(true);
});

test("PL.b absent workspaces returns root, and folders without a tracked package.json are not listed", () => {
  expect(listWorkspacePackages({}, ["package.json", "src/index.ts"])).toEqual([
    ".",
  ]);
  expect(isWorkspaceRepository(["."])).toBe(false);
  expect(
    listWorkspacePackages({ workspaces: { catalog: {} } }, ["package.json"]),
  ).toEqual(["."]);
  expect(
    listWorkspacePackages({ workspaces: { catalogs: { default: {} } } }, [
      "package.json",
    ]),
  ).toEqual(["."]);
  expect(listWorkspacePackages(undefined, ["package.json"])).toEqual(["."]);

  expect(
    listWorkspacePackages({ workspaces: ["packages/*", "tools/*"] }, [
      "package.json",
      "packages/tracked/package.json",
      "packages/untracked/src/index.ts",
      "tools/no-manifest/README.md",
    ]),
  ).toEqual(["packages/tracked"]);
});

test("PL.c malformed workspaces shapes throw with a Repair line", () => {
  for (const manifest of [
    null,
    "not-an-object",
    [],
    { workspaces: "packages/*" },
    { workspaces: 42 },
    { workspaces: [123] },
    { workspaces: {} },
    { workspaces: { unexpected: [] } },
    { workspaces: { packages: ["packages/*"], unexpected: true } },
    { workspaces: { packages: "packages/*" } },
    { workspaces: { packages: [null] } },
  ]) {
    expect(() => listWorkspacePackages(manifest, [])).toThrow("Repair:");
  }
});

test("PL.d property: generated workspaces shapes agree across array and object forms and match the independent oracle", () => {
  const next = seededRandom(0x5eed1234);
  for (let trial = 0; trial < 120; trial += 1) {
    const { tracked, trackedWithManifest } = generateTrackedWorkspace(next);
    const mode = pick(next, ["absent", "object-no-packages", "patterns"]);
    if (mode === "absent") {
      expect(listWorkspacePackages({ name: "one-pkg" }, tracked)).toEqual([
        ".",
      ]);
      continue;
    }
    if (mode === "object-no-packages") {
      expect(
        listWorkspacePackages({ workspaces: { catalog: {} } }, tracked),
      ).toEqual(["."]);
      continue;
    }
    const generated = generateWorkspacePatterns(next);
    const expected = expectedPackages(trackedWithManifest, generated);
    const fromArray = listWorkspacePackages(
      { workspaces: generated.rawPatterns },
      tracked,
    );
    const fromObject = listWorkspacePackages(
      { workspaces: { packages: generated.rawPatterns } },
      tracked,
    );
    expect(fromArray).toEqual(expected);
    expect(fromObject).toEqual(expected);
    expect([...new Set(fromArray)].sort()).toEqual(fromArray);
    expect(isWorkspaceRepository(fromArray)).toBe(true);
  }
});

test("PL.e !dir/** exclusion drops the excluded folder itself as Bun 1.4.5 bun.lock lists", () => {
  const bunLockExpected = ["packages/a", "packages/b", "packages/la"];
  const tracked = [
    "package.json",
    "packages/a/package.json",
    "packages/b/package.json",
    "packages/la/package.json",
    "packages/legacy/package.json",
  ];
  expect(
    listWorkspacePackages(
      { workspaces: ["packages/*", "!packages/legacy/**"] },
      tracked,
    ),
  ).toEqual(bunLockExpected);
});

test("PL.f wildcard globs skip dot-prefixed segments unless the pattern spells the dot segment out, matching Bun 1.4.5 bun.lock", () => {
  const cases: readonly {
    readonly workspaces: readonly string[];
    readonly tracked: readonly string[];
    readonly bunLockExpected: readonly string[];
  }[] = [
    {
      workspaces: ["packages/*"],
      tracked: [
        "package.json",
        "packages/a/package.json",
        "packages/.dot/package.json",
      ],
      bunLockExpected: ["packages/a"],
    },
    {
      workspaces: ["*/*"],
      tracked: [
        "package.json",
        "packages/a/package.json",
        ".hidden/z/package.json",
      ],
      bunLockExpected: ["packages/a"],
    },
    {
      workspaces: ["**"],
      tracked: [
        "package.json",
        "packages/a/package.json",
        ".hidden/z/package.json",
      ],
      bunLockExpected: ["packages/a"],
    },
    {
      workspaces: [".hidden/*", "packages/.dot"],
      tracked: [
        "package.json",
        "packages/.dot/package.json",
        ".hidden/z/package.json",
        ".hidden/.inner/package.json",
      ],
      bunLockExpected: [".hidden/z", "packages/.dot"],
    },
  ];
  for (const item of cases) {
    expect(
      listWorkspacePackages({ workspaces: item.workspaces }, item.tracked),
    ).toEqual([...item.bunLockExpected]);
  }
});

test("PL.g workspace folders whose package.json lacks a non-empty string name are omitted as Bun 1.4.5 bun.lock omits them", () => {
  const bunLockExpected = ["packages/a"];
  const manifests = new Map<string, unknown>([
    ["packages/a/package.json", { name: "@t/a" }],
    ["packages/empty/package.json", {}],
    ["packages/blank-name/package.json", { name: "" }],
    ["packages/num-name/package.json", { name: 123 }],
  ]);
  const tracked = [
    "package.json",
    "packages/a/package.json",
    "packages/empty/package.json",
    "packages/blank-name/package.json",
    "packages/num-name/package.json",
  ];
  expect(
    listWorkspacePackages(
      { workspaces: ["packages/*"] },
      tracked,
      (path: string) => manifests.get(path),
    ),
  ).toEqual(bunLockExpected);
  expect(
    listWorkspacePackages(
      { workspaces: ["packages/a", "packages/empty"] },
      tracked,
      (path: string) => manifests.get(path),
    ),
  ).toEqual(bunLockExpected);
});

test("PL.h extglob workspace patterns match real bun install (bun.lock) dotfile behavior on Bun 1.4.5", async () => {
  const tracked = [
    "package.json",
    "packages/.dot/package.json",
    "packages/.hidden/package.json",
    "packages/app/package.json",
    "packages/foo/package.json",
  ];
  for (const workspaces of [["packages/@(.dot|app)"], ["packages/!(foo)"]]) {
    const dir = testFolder("package-lister-extglob-");
    created.push(dir);
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "root", private: true, workspaces }),
    );
    for (const pkg of [".dot", ".hidden", "app", "foo"]) {
      mkdirSync(join(dir, "packages", pkg), { recursive: true });
      writeFileSync(
        join(dir, "packages", pkg, "package.json"),
        JSON.stringify({
          name: `pkg-${pkg.replace(".", "dot-")}`,
          version: "0.0.0",
        }),
      );
    }
    const child = startChild([process.execPath, "install", "--lockfile-only"], {
      cwd: dir,
      env: withoutRepositoryLocation(process.env),
      limitMilliseconds: 10_000,
    });
    const finished = await child.finished;
    expect(finished).toMatchObject({ kind: "exited", exitCode: 0 });
    const lock = Bun.JSONC.parse(
      readFileSync(join(dir, "bun.lock"), "utf8"),
    ) as { readonly workspaces?: Readonly<Record<string, unknown>> };
    const bunLockExpected = Object.keys(lock.workspaces ?? {})
      .filter((key) => key !== "")
      .sort();
    expect(listWorkspacePackages({ workspaces }, tracked)).toEqual(
      bunLockExpected,
    );
  }
});
