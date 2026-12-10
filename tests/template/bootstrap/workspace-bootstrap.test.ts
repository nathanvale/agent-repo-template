import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

function json(destination: string, path: string): unknown {
  return JSON.parse(readFileSync(join(destination, path), "utf8"));
}

function field(value: unknown, ...keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (current, key) => Reflect.get(Object(current), key),
    value,
  );
}

async function bootstrapped(
  name: string,
  ...options: readonly string[]
): Promise<string> {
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

const plantedFailingTest = `import { expect, test } from "bun:test";

test("planted failure in the Front door package", () => {
  expect(1).toBe(2);
});
`;

describe("Bootstrap with --front-door-package packages/demo", () => {
  test(
    "writes a Workspace repository that installs, passes bun run check, lists its four packages, and fails check on a planted failing test in packages/demo/tests",
    async () => {
      const destination = await bootstrapped(
        "workspace-app",
        "--front-door-package",
        "packages/demo",
      );
      stageGeneratedRepository(destination);
      requireSuccess(
        await runIn(destination, ["install"], {}),
        "first install writes the workspace lockfile",
      );
      requireSuccess(
        await runIn(destination, ["install", "--frozen-lockfile"], {}),
        "frozen install",
      );
      requireSuccess(
        await runIn(destination, ["run", "check"], {}),
        "fresh Workspace repository passes bun run check",
      );
      const listed = await runIn(
        destination,
        ["x", "turbo", "ls", "--output=json"],
        { TURBO_TELEMETRY_DISABLED: "1" },
      );
      requireSuccess(listed, "turbo ls");
      const items = field(
        JSON.parse(listed.stdout.slice(listed.stdout.indexOf("{"))),
        "packages",
        "items",
      );
      expect(
        (Array.isArray(items) ? items : [])
          .map(
            (item: unknown) =>
              `${String(field(item, "name"))} ${String(field(item, "path"))}`,
          )
          .toSorted(),
      ).toEqual([
        "@repo/demo packages/demo",
        "@repo/repository-checks packages/repository-checks",
        "@repo/test-support packages/test-support",
        "workspace-app ",
      ]);
      expect(json(destination, ".template.json")).toMatchObject({
        layout: { kind: "workspace", frontDoorPackage: "packages/demo" },
      });

      writeFileSync(
        join(destination, "packages/demo/tests/planted.test.ts"),
        plantedFailingTest,
      );
      const planted = await runIn(destination, ["run", "check"], {});
      expect({
        exitCode: planted.exitCode,
        failedTask: `${planted.stdout}${planted.stderr}`.includes(
          "@repo/demo#test",
        ),
      }).toEqual({ exitCode: 1, failedTask: true });
    },
    processWatchdog(10),
  );

  test(
    "keeps only repository tooling in root dependencies: the kernel, through the one catalog entry",
    async () => {
      const destination = await bootstrapped(
        "workspace-root",
        "--front-door-package",
        "packages/demo",
      );
      const root = json(destination, "package.json");
      const pin = field(root, "workspaces", "catalog", "agent-cli-kernel");
      expect({
        dependencies: field(root, "dependencies"),
        workspaces: field(root, "workspaces", "packages"),
        pinned: typeof pin === "string" && pin.startsWith("github:"),
        frontDoor: field(
          json(destination, "packages/demo/package.json"),
          "dependencies",
        ),
      }).toEqual({
        dependencies: { "agent-cli-kernel": "catalog:" },
        workspaces: [".", "packages/*"],
        pinned: true,
        frontDoor: { "agent-cli-kernel": "catalog:" },
      });
    },
    processWatchdog(1),
  );
});

describe("Bootstrap without --front-door-package", () => {
  test(
    "writes one package: no packages folder, no workspaces, no catalog and no layout in the stamp",
    async () => {
      const destination = await bootstrapped("one-package-app");
      const root = json(destination, "package.json");
      expect({
        packages: existsSync(join(destination, "packages")),
        workspaces: field(root, "workspaces"),
        catalog: field(root, "catalog"),
        layout: field(json(destination, ".template.json"), "layout"),
        frontDoor: existsSync(join(destination, "src/cli.ts")),
      }).toEqual({
        packages: false,
        workspaces: undefined,
        catalog: undefined,
        layout: undefined,
        frontDoor: true,
      });
    },
    processWatchdog(1),
  );
});
