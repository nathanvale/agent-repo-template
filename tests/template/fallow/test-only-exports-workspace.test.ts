import { describe, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { write } from "../../support/fixture-files.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();
const pass = "quality:fallow:test-only-exports";
const plantedModule = "packages/demo/src/planted-probe.ts";

async function workspaceRepository(): Promise<string> {
  const destination = join(temporaryRoot(), "workspace-app");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/spec",
      "--front-door-package",
      "packages/demo",
      "--json",
    ),
    "bootstrap a Workspace repository",
  );
  stageGeneratedRepository(destination);
  requireSuccess(
    await runIn(destination, ["install", "--frozen-lockfile"], {}),
    "frozen install",
  );
  return destination;
}

function plant(destination: string, exports: readonly string[]): void {
  write(
    destination,
    plantedModule,
    exports
      .map((name) => `export function ${name}(): number {\n  return 1;\n}\n`)
      .join("\n"),
  );
  write(
    destination,
    "packages/demo/tests/planted-probe.test.ts",
    `import { expect, test } from "bun:test";\nimport { ${exports.join(", ")} } from "../src/planted-probe.ts";\n\ntest("planted", () => {\n${exports.map((name) => `  expect(${name}()).toBe(1);`).join("\n")}\n});\n`,
  );
}

describe("the production-mode Fallow pass in a Workspace repository", () => {
  test(
    "judges the Front door package's src: a planted export only a test reaches is refused, one production code also uses passes",
    async () => {
      const destination = await workspaceRepository();
      const fresh = await runIn(destination, ["run", "--silent", pass], {});
      expect(
        { exit: fresh.exitCode, stderr: fresh.stderr },
        "control: a fresh Workspace repository passes",
      ).toEqual({ exit: 0, stderr: "" });

      appendFileSync(
        join(destination, "packages/demo/src/cli.ts"),
        `\nimport { plantedUsedByProduction } from "./planted-probe.ts";\nvoid plantedUsedByProduction;\n`,
      );
      plant(destination, ["plantedUsedByProduction"]);
      const control = await runIn(destination, ["run", "--silent", pass], {});
      expect(
        { exit: control.exitCode, stderr: control.stderr },
        "positive control: an export production code also uses passes",
      ).toEqual({ exit: 0, stderr: "" });

      plant(destination, ["plantedOnlyByTests", "plantedUsedByProduction"]);
      const planted = await runIn(destination, ["run", "--silent", pass], {});
      expect({
        exit: planted.exitCode,
        lines: planted.stderr.trimEnd().split("\n"),
      }).toEqual({
        exit: 1,
        lines: [
          `${pass}: export plantedOnlyByTests in ${plantedModule}: no production code reaches it. Repair: use it from production code, move it into the test, or delete it, then run bun run ${pass} again.`,
        ],
      });
    },
    processWatchdog(6, 1),
  );
});
