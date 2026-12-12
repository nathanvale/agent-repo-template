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
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";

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

async function consumerTestHashes(
  destination: string,
): Promise<{ demo: unknown; checks: unknown }> {
  const dry = await runIn(
    destination,
    ["x", "turbo", "run", "test", "--dry=json"],
    { TURBO_TELEMETRY_DISABLED: "1" },
  );
  requireSuccess(dry, "turbo run test --dry=json");
  const tasks = field(
    JSON.parse(dry.stdout.slice(dry.stdout.indexOf("{"))),
    "tasks",
  );
  const hashOf = (taskId: string): unknown =>
    field(
      (Array.isArray(tasks) ? tasks : []).find(
        (task: unknown) => field(task, "taskId") === taskId,
      ),
      "hash",
    );
  return {
    demo: hashOf("@repo/demo#test"),
    checks: hashOf("@repo/repository-checks#test"),
  };
}

const deadAddress = "http://127.0.0.1:9";
const blocked: Record<string, string> = {
  HTTPS_PROXY: deadAddress,
  HTTP_PROXY: deadAddress,
  https_proxy: deadAddress,
  http_proxy: deadAddress,
  NO_PROXY: "",
  no_proxy: "",
};

const plantedFailingTest = `import { expect, test } from "bun:test";

test("planted failure in the Front door package", () => {
  expect(1).toBe(2);
});
`;

describe("Bootstrap with --front-door-package packages/demo", () => {
  test(
    "writes a Workspace repository with the workspace Kernel lockfile for packages/demo, which installs with --frozen-lockfile from Bun's cache with the network blocked and unchanged, then passes bun run check with no plain install between, lists its four packages, reruns both consumers' tests when the shared test runner changes, and fails check on a planted failing test in packages/demo/tests",
    async () => {
      const cached = await bootstrapped(
        "workspace-cache",
        "--front-door-package",
        "packages/demo",
      );
      stageGeneratedRepository(cached);
      const cold = await runIn(cached, ["install", "--frozen-lockfile"], {
        ...blocked,
        BUN_INSTALL_CACHE_DIR: join(temporaryRoot(), "empty-bun-cache"),
      });
      expect(
        cold.exitCode,
        `control: a frozen install from an empty Bun cache must fail with the network blocked, or the blocked step below proves nothing. Output: ${cold.stderr}${cold.stdout}`,
      ).not.toBe(0);
      requireSuccess(
        await runIn(cached, ["install", "--frozen-lockfile"], {}),
        "frozen install with the network open, so Bun's cache holds every locked package",
      );
      const destination = await bootstrapped(
        "workspace-app",
        "--front-door-package",
        "packages/demo",
      );
      stageGeneratedRepository(destination);
      const written = readFileSync(join(destination, "bun.lock"), "utf8");
      const locked: unknown = Bun.JSONC.parse(written);
      expect({
        frontDoor: field(locked, "workspaces", "packages/demo", "name"),
        entry: field(locked, "packages", "@repo/demo"),
        overlayFolderLeft: written.includes("front-door-package"),
      }).toEqual({
        frontDoor: "@repo/demo",
        entry: ["@repo/demo@workspace:packages/demo"],
        overlayFolderLeft: false,
      });
      requireSuccess(
        await runIn(destination, ["install", "--frozen-lockfile"], blocked),
        "frozen install with the network blocked, from the lockfile Bootstrap wrote",
      );
      expect(readFileSync(join(destination, "bun.lock"), "utf8")).toBe(written);
      requireSuccess(
        await runIn(destination, ["run", "check"], {}, generatedCheckBound),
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

      const before = await consumerTestHashes(destination);
      const runner = join(destination, "packages/test-support/src/test-run.ts");
      const runnerText = readFileSync(runner, "utf8");
      writeFileSync(runner, `${runnerText}\n`);
      const after = await consumerTestHashes(destination);
      writeFileSync(runner, runnerText);
      expect({
        demo: before.demo !== after.demo,
        checks: before.checks !== after.checks,
      }).toEqual({ demo: true, checks: true });

      writeFileSync(
        join(destination, "packages/demo/tests/planted.test.ts"),
        plantedFailingTest,
      );
      const planted = await runIn(
        destination,
        ["run", "check"],
        {},
        generatedCheckBound,
      );
      expect(
        {
          exitCode: planted.exitCode,
          failedTask: `${planted.stdout}${planted.stderr}`.includes(
            "@repo/demo#test",
          ),
        },
        `${planted.stderr}${planted.stdout}`,
      ).toEqual({ exitCode: 1, failedTask: true });
    },
    processWatchdog(10, 2),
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
  test(
    "writes an AGENTS.md that names the CLI and commands under packages/demo/src and says the kernel stays in the root dependencies",
    async () => {
      const destination = await bootstrapped(
        "workspace-agents",
        "--front-door-package",
        "packages/demo",
      );
      const agents = readFileSync(join(destination, "AGENTS.md"), "utf8");
      expect({
        frontDoor: agents.includes(
          "Use the existing repository CLI at packages/demo/src/cli.ts. Add commands through packages/demo/src/commands.ts.",
        ),
        kernelStays: agents.includes(
          "The kernel stays in the root package.json dependencies",
        ),
        neverMoved: agents.includes("never move it into a package"),
      }).toEqual({ frontDoor: true, kernelStays: true, neverMoved: true });
    },
    processWatchdog(1),
  );
});

describe("Bootstrap without --front-door-package", () => {
  test(
    "writes one package: no packages folder, no workspaces, no catalog, no layout in the stamp, and an AGENTS.md naming src/cli.ts without the workspace kernel rule",
    async () => {
      const destination = await bootstrapped("one-package-app");
      const root = json(destination, "package.json");
      const agents = readFileSync(join(destination, "AGENTS.md"), "utf8");
      expect({
        packages: existsSync(join(destination, "packages")),
        workspaces: field(root, "workspaces"),
        catalog: field(root, "catalog"),
        layout: field(json(destination, ".template.json"), "layout"),
        frontDoor: existsSync(join(destination, "src/cli.ts")),
        agentsFrontDoor: agents.includes(
          "Use the existing repository CLI at src/cli.ts. Add commands through src/commands.ts.",
        ),
        agentsKernelRule: agents.includes("The kernel stays in the root"),
      }).toEqual({
        packages: false,
        workspaces: undefined,
        catalog: undefined,
        layout: undefined,
        frontDoor: true,
        agentsFrontDoor: true,
        agentsKernelRule: false,
      });
    },
    processWatchdog(1),
  );
});
