import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Layout, layoutOf } from "../../../src/shared/layout.ts";
import {
  ROOT,
  bootstrapCliFixture,
  invoke,
  runCommand,
} from "../../support/bootstrap-cli-fixture.ts";
import { siblingKernel } from "../../support/kernel-sibling.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

const segmentStart = "abcdefghijklmnopqrstuvwxyz0123456789";
const segmentRest = `${segmentStart}._-`;
const reservedSegments = ["test-support", "repository-checks"];

function layoutRead(value: string): Layout | string {
  try {
    return layoutOf(value);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function specAccepts(value: string): boolean {
  const prefix = "packages/";
  if (value.slice(0, prefix.length) !== prefix) return false;
  const segment = value.slice(prefix.length);
  if (segment === "" || reservedSegments.includes(segment)) return false;
  return [...segment].every((character, index) =>
    (index === 0 ? segmentStart : segmentRest).includes(character),
  );
}

function generatedValues(count: number): string[] {
  const outside = "/AZ ~:";
  let seed = 326;
  const next = (bound: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor(seed / 65_536) % bound;
  };
  const pick = (from: string) => from[next(from.length)] ?? "";
  const prefixes = ["packages/", "packages/", "packages", "", "./packages/"];
  return Array.from({ length: count }, () => {
    const tail = Array.from({ length: next(7) }, () =>
      next(6) === 0 ? pick(outside) : pick(segmentRest),
    ).join("");
    return `${prefixes[next(prefixes.length)] ?? ""}${tail}`;
  });
}

describe("the --front-door-package value", () => {
  test("accepts a value exactly when it is packages/ and one new plain folder name, over generated values", () => {
    const values = [
      ...generatedValues(2_000),
      "packages/demo",
      "packages/skills-cli",
      "packages/test-support",
      "packages/repository-checks",
    ];
    const accepted = values.filter((value) => specAccepts(value));
    expect(accepted.length).toBeGreaterThan(20);
    expect(values.length - accepted.length).toBeGreaterThan(20);
    for (const value of values)
      expect([value, typeof layoutRead(value) !== "string"]).toEqual([
        value,
        specAccepts(value),
      ]);
  });

  test.each([
    ["src", "is not under packages/"],
    ["../x", "is not under packages/"],
    ["packages/a/b", "is not packages/ and one plain folder name"],
    ["packages/", "is not packages/ and one plain folder name"],
    ["packages/..", "is not packages/ and one plain folder name"],
    ["packages/Demo", "is not packages/ and one plain folder name"],
    ["packages/test-support", "is a folder the template writes its own"],
    ["packages/repository-checks", "is a folder the template writes its own"],
  ])("refuses %p, naming the broken rule", (value, problem) => {
    expect(layoutRead(value)).toContain(
      `--front-door-package ${JSON.stringify(value)} ${problem}`,
    );
  });

  test("records the workspace layout for packages/demo", () => {
    expect(layoutRead("packages/demo")).toEqual({
      kind: "workspace",
      frontDoorPackage: "packages/demo",
    });
  });
});

describe("Bootstrap with a refused --front-door-package", () => {
  test.each([["../x"], ["src"], ["packages/a/b"], ["packages/test-support"]])(
    "refuses %p with exit 2 and writes nothing",
    async (value) => {
      const root = temporaryRoot();
      const destination = join(root, "refused");
      const refused = await invoke(
        "--destination",
        destination,
        "--source-packet",
        "https://example.test/spec",
        "--front-door-package",
        value,
        "--json",
      );
      const error: unknown = Reflect.get(
        Object(JSON.parse(refused.stderr)),
        "error",
      );
      const field = (key: string) => String(Reflect.get(Object(error), key));
      expect(
        {
          exitCode: refused.exitCode,
          code: field("code"),
          namesValue: field("message").includes(JSON.stringify(value)),
          namesRepair: field("repair").includes(
            "--front-door-package packages/NAME",
          ),
        },
        `${refused.stderr}${refused.stdout}`,
      ).toEqual({
        exitCode: 2,
        code: "invalid_front_door_package",
        namesValue: true,
        namesRepair: true,
      });
      expect(readdirSync(root)).toEqual([]);
    },
    processWatchdog(1),
  );

  async function frontDoorBootstrap(root: string, value: string) {
    const destination = join(root, "app");
    const run = await runCommand(
      ROOT,
      [
        process.execPath,
        "run",
        "--silent",
        "bootstrap",
        "--destination",
        destination,
        "--source-packet",
        "https://example.test/spec",
        "--front-door-package",
        value,
        "--json",
      ],
      {
        ...process.env,
        XDG_STATE_HOME: join(root, "state"),
        KERNEL_REPOSITORY: siblingKernel(ROOT, process.env),
      },
    );
    const envelope: unknown = JSON.parse(run.stdout);
    const result: unknown = Reflect.get(Object(envelope), "result");
    return {
      destination,
      exitCode: run.exitCode,
      causeCode: String(Reflect.get(Object(result), "causeCode")),
      message: String(Reflect.get(Object(envelope), "message")),
    };
  }

  test(
    "the front door's bootstrap route refuses the value before any write",
    async () => {
      const refused = await frontDoorBootstrap(temporaryRoot(), "packages/a/b");
      expect(
        {
          exitCode: refused.exitCode,
          causeCode: refused.causeCode,
          namesValue: refused.message.includes('"packages/a/b"'),
          written: existsSync(refused.destination),
        },
        refused.message,
      ).toEqual({
        exitCode: 3,
        causeCode: "DOMAIN_BOOTSTRAP_REFUSED",
        namesValue: true,
        written: false,
      });
    },
    processWatchdog(1),
  );

  test(
    "the front door's bootstrap route writes a Workspace repository for an accepted value",
    async () => {
      const written = await frontDoorBootstrap(
        temporaryRoot(),
        "packages/demo",
      );
      const stamp: unknown = JSON.parse(
        readFileSync(join(written.destination, ".template.json"), "utf8"),
      );
      const layout: unknown = Reflect.get(Object(stamp), "layout");
      expect(
        {
          exitCode: written.exitCode,
          causeCode: written.causeCode,
          layout,
          frontDoor: existsSync(
            join(written.destination, "packages/demo/src/cli.ts"),
          ),
        },
        written.message,
      ).toEqual({
        exitCode: 0,
        causeCode: "SUCCESS_COMPLETED",
        layout: { kind: "workspace", frontDoorPackage: "packages/demo" },
        frontDoor: true,
      });
    },
    processWatchdog(2),
  );
});
