import { expect, test } from "bun:test";
import { mergeTemplateUpgradeJson } from "../../../src/template-upgrade/template-upgrade.ts";

const TURBO_EXTENDS = "$TURBO_EXTENDS$";
const ITEMS = [
  "dist/**",
  "coverage/**",
  ".cache/**",
  "!dist/cache/**",
  "^build",
  "transit",
  "lib/**",
  "out/**",
];
const FIELDS = ["outputs", "inputs", "dependsOn", "env"];
const CASES = 400;
const PACKAGE_TURBO = "packages/demo/turbo.json";

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick(random: () => number, pool: readonly string[]): string[] {
  return pool.filter(() => random() < 0.4);
}

function changed(
  random: () => number,
  base: readonly string[],
): {
  readonly items: string[];
  readonly removed: string[];
  readonly added: string[];
} {
  const removed = base.filter(() => random() < 0.3);
  const added = pick(
    random,
    ITEMS.filter((item) => !base.includes(item)),
  );
  return {
    items: [...base.filter((item) => !removed.includes(item)), ...added],
    removed,
    added,
  };
}

function configuration(field: string, items: readonly string[]): string {
  return `${JSON.stringify(
    {
      extends: ["//"],
      tasks: { test: { [field]: [TURBO_EXTENDS, ...items] } },
    },
    null,
    2,
  )}\n`;
}

function mergedField(text: string, field: string): unknown {
  return Reflect.get(
    Object(
      Reflect.get(
        Object(Reflect.get(Object(JSON.parse(text)), "tasks")),
        "test",
      ),
    ),
    field,
  );
}

function mergedItems(text: string | undefined, field: string): unknown[] {
  const items = mergedField(text ?? "{}", field);
  return Array.isArray(items) ? items : [];
}

function mergeCase(random: () => number, field: string) {
  const base = pick(random, ITEMS);
  const ours = changed(random, base);
  const next = changed(random, base);
  const merged = mergeTemplateUpgradeJson(
    configuration(field, ours.items),
    configuration(field, base),
    configuration(field, next.items),
    PACKAGE_TURBO,
  );
  const removed = new Set([...ours.removed, ...next.removed]);
  const kept = base.filter((item) => !removed.has(item));
  const [first, ...rest] = mergedItems(merged?.mergedText, field);
  const inputs = { field, base, ours: ours.items, next: next.items };
  return {
    actual: {
      inputs,
      conflicts: merged?.conflictPaths,
      first,
      rest: rest.map(String).sort(),
    },
    expected: {
      inputs,
      conflicts: [],
      first: TURBO_EXTENDS,
      rest: [...new Set([...kept, ...ours.added, ...next.added])].sort(),
    },
  };
}

test("a Package Configuration array starting with $TURBO_EXTENDS$, changed on both sides, merges with the marker first, every kept and added item once, and no removed item", () => {
  const random = seeded(329);
  const cases = Array.from({ length: CASES }, (_, index) =>
    mergeCase(random, FIELDS[index % FIELDS.length] ?? "outputs"),
  );
  expect(cases.map((one) => one.actual)).toEqual(
    cases.map((one) => one.expected),
  );
});

test("an array whose owner or template dropped $TURBO_EXTENDS$ still conflicts when both sides changed it, and so does an array without the marker", () => {
  const conflicts = (ours: unknown[], base: unknown[], next: unknown[]) =>
    mergeTemplateUpgradeJson(
      JSON.stringify({ outputs: ours }),
      JSON.stringify({ outputs: base }),
      JSON.stringify({ outputs: next }),
      PACKAGE_TURBO,
    )?.conflictPaths;
  expect({
    ownerDroppedMarker: conflicts(
      ["dist/**", "coverage/**"],
      [TURBO_EXTENDS, "dist/**"],
      [TURBO_EXTENDS, "dist/**", ".cache/**"],
    ),
    templateDroppedMarker: conflicts(
      [TURBO_EXTENDS, "dist/**", "coverage/**"],
      [TURBO_EXTENDS, "dist/**"],
      ["dist/**", ".cache/**"],
    ),
    noMarker: conflicts(
      ["dist/**", "coverage/**"],
      ["dist/**"],
      ["dist/**", ".cache/**"],
    ),
  }).toEqual({
    ownerDroppedMarker: ["$.outputs"],
    templateDroppedMarker: ["$.outputs"],
    noMarker: ["$.outputs"],
  });
});

test("only a turbo.json merges a $TURBO_EXTENDS$ array changed on both sides; the same array in package.json or .changeset/config.json conflicts", () => {
  const conflicts = (relativePath: string) =>
    mergeTemplateUpgradeJson(
      JSON.stringify({ files: [TURBO_EXTENDS, "dist/**", "coverage/**"] }),
      JSON.stringify({ files: [TURBO_EXTENDS, "dist/**"] }),
      JSON.stringify({ files: [TURBO_EXTENDS, "dist/**", ".cache/**"] }),
      relativePath,
    )?.conflictPaths;
  expect({
    rootTurbo: conflicts("turbo.json"),
    packageTurbo: conflicts(PACKAGE_TURBO),
    rootPackage: conflicts("package.json"),
    workspacePackage: conflicts("packages/demo/package.json"),
    changesetConfig: conflicts(".changeset/config.json"),
    turboNamedFolder: conflicts("turbo.json/package.json"),
  }).toEqual({
    rootTurbo: [],
    packageTurbo: [],
    rootPackage: ["$.files"],
    workspacePackage: ["$.files"],
    changesetConfig: ["$.files"],
    turboNamedFolder: ["$.files"],
  });
});
