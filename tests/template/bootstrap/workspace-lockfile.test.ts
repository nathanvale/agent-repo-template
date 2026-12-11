import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FrontDoorPackage } from "../../../src/shared/layout.ts";
import {
  KERNEL_LOCKFILE,
  kernelLockfilePathOf,
  WORKSPACE_KERNEL_LOCKFILE,
  workspaceLockfileOf,
} from "../../../src/shared/recipe.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";

const committed = readFileSync(
  join(ROOT, "generated-repository/workspace/bun.lock"),
  "utf8",
);
const committedFolder = "packages/front-door-package";

function field(value: unknown, ...keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (current, key) =>
      typeof current === "object" &&
      current !== null &&
      Object.hasOwn(current, key)
        ? Reflect.get(current, key)
        : undefined,
    value,
  );
}

function generatedSegments(seed: number, count: number): string[] {
  const first = "abcdefghijklmnopqrstuvwxyz0123456789";
  const rest = `${first}._-`;
  let state = seed;
  const next = (bound: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor(state / 65_536) % bound;
  };
  return Array.from(
    { length: count },
    () =>
      `${first[next(first.length)]}${Array.from({ length: next(12) }, () => rest[next(rest.length)]).join("")}`,
  );
}

const segments = [
  "a",
  "0",
  "demo",
  "skills-cli",
  "x.y",
  "a_b",
  "zzz",
  "front-door-package-2",
  "front-door",
  "a$&b",
  "a$$b",
  ...generatedSegments(328, 24),
];

function withoutFrontDoor(
  lockfile: unknown,
  folder: string,
  name: string,
): unknown {
  const parsed: unknown = structuredClone(lockfile);
  for (const [key, entry] of [
    ["workspaces", folder],
    ["packages", name],
  ] as const) {
    const holder = field(parsed, key);
    if (typeof holder === "object" && holder !== null)
      Reflect.deleteProperty(holder, entry);
  }
  return parsed;
}

describe("the workspace Kernel lockfile written for a Front door package", () => {
  test("the committed lockfile names the Overlay's own Front door package, packages/front-door-package", () => {
    const parsed: unknown = Bun.JSONC.parse(committed);
    expect({
      name: field(parsed, "workspaces", committedFolder, "name"),
      entry: field(parsed, "packages", "@repo/front-door-package"),
    }).toEqual({
      name: "@repo/front-door-package",
      entry: ["@repo/front-door-package@workspace:packages/front-door-package"],
    });
  });

  test.each(segments)(
    "for packages/%s names that folder and @repo/<folder> in place of the Overlay's own, and changes nothing else",
    (segment) => {
      const folder: FrontDoorPackage = `packages/${segment}`;
      const name = `@repo/${segment}`;
      const written = workspaceLockfileOf(committed, folder);
      const parsed: unknown = Bun.JSONC.parse(written);
      expect({
        leftover: written.includes('front-door-package"'),
        name: field(parsed, "workspaces", folder, "name"),
        entry: field(parsed, "packages", name),
        rest: withoutFrontDoor(parsed, folder, name),
      }).toEqual({
        leftover: false,
        name,
        entry: [`${name}@workspace:${folder}`],
        rest: withoutFrontDoor(
          Bun.JSONC.parse(committed),
          committedFolder,
          "@repo/front-door-package",
        ),
      });
    },
  );

  test("for the Overlay's own Front door package is the committed lockfile, byte for byte", () => {
    expect(workspaceLockfileOf(committed, committedFolder)).toBe(committed);
  });

  test("each Layout reads its own Kernel lockfile", () => {
    expect({
      onePackage: kernelLockfilePathOf({ kind: "one-package" }),
      workspace: kernelLockfilePathOf({
        kind: "workspace",
        frontDoorPackage: "packages/demo",
      }),
      constants: [KERNEL_LOCKFILE, WORKSPACE_KERNEL_LOCKFILE],
    }).toEqual({
      onePackage: "generated-repository/bun.lock",
      workspace: "generated-repository/workspace/bun.lock",
      constants: [
        "generated-repository/bun.lock",
        "generated-repository/workspace/bun.lock",
      ],
    });
  });
});
