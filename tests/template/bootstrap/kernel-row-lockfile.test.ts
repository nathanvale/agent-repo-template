import { describe, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Layout } from "../../../src/shared/layout.ts";
import {
  KERNEL_LOCKFILE,
  WORKSPACE_KERNEL_LOCKFILE,
} from "../../../src/shared/recipe.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  bootstrapRow,
  generatedJson,
  kernelRowFixture,
  leftBehind,
} from "../../support/recipe-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { callInCopy, templateCopy } from "../../support/template-copy.ts";

const run = kernelRowFixture();
const folder = ownedFolders();
const workspace: Layout = {
  kind: "workspace",
  frontDoorPackage: "packages/demo",
};

function field(value: unknown, ...keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (current, key) => Reflect.get(Object(current), key),
    value,
  );
}

describe("the kernel row's lockfile", () => {
  test(
    "a kernel lockfile asked of a template that holds none is refused before any staging folder exists",
    async () => {
      const row = run();
      const copy = templateCopy(folder("kernel-row-template-"), [
        KERNEL_LOCKFILE,
      ]);
      expect(
        await callInCopy(
          copy,
          "src/bootstrap/bootstrap.ts",
          "bootstrapWithKernel",
          {
            ...row.request,
            lockfile: "committed",
          },
        ),
      ).toEqual({
        refused: {
          code: "kernel_lockfile_missing",
          message: `the template has no kernel lockfile at ${KERNEL_LOCKFILE}`,
        },
      });
      expect(leftBehind(row)).toBe("no folder");
    },
    processWatchdog(1),
  );

  test(
    "a Workspace Bootstrap asked for the committed kernel lockfile of a template that holds only the one-package one is refused, naming the workspace Kernel lockfile, before any staging folder exists",
    async () => {
      const row = run();
      const copy = templateCopy(folder("kernel-row-template-"), [
        "generated-repository/workspace/bun.lock",
      ]);
      expect(
        await callInCopy(
          copy,
          "src/bootstrap/bootstrap.ts",
          "bootstrapWithKernel",
          { ...row.request, lockfile: "committed", layout: workspace },
        ),
      ).toEqual({
        refused: {
          code: "kernel_lockfile_missing",
          message:
            "the template has no kernel lockfile at generated-repository/workspace/bun.lock",
        },
      });
      expect(leftBehind(row)).toBe("no folder");
    },
    processWatchdog(1),
  );

  test("the template's workspace Kernel lockfile reaches a Workspace repository written for its Front door package, and nothing else changes", async () => {
    const { destination, request } = run();
    await bootstrapRow({
      ...request,
      lockfile: "committed",
      layout: workspace,
    });
    const written = readFileSync(join(destination, "bun.lock"), "utf8");
    const committed = readFileSync(
      join(ROOT, WORKSPACE_KERNEL_LOCKFILE),
      "utf8",
    );
    expect({
      frontDoor: field(
        Bun.JSONC.parse(written),
        "workspaces",
        "packages/demo",
        "name",
      ),
      others: written
        .replaceAll("@repo/demo", "@repo/front-door-package")
        .replaceAll("packages/demo", "packages/front-door-package"),
    }).toEqual({ frontDoor: "@repo/demo", others: committed });
  });

  test("the template's kernel lockfile reaches the generated repository byte for byte", async () => {
    const { destination, request } = run();
    await bootstrapRow({ ...request, lockfile: "committed" });
    expect(readFileSync(join(destination, "bun.lock"), "utf8")).toBe(
      readFileSync(join(ROOT, KERNEL_LOCKFILE), "utf8"),
    );
  });

  test("supplied bytes reach the generated repository unchanged, after token substitution, even where they hold a token or are not UTF-8 text", async () => {
    const { destination, request } = run();
    const bytes = new Uint8Array(
      Buffer.concat([
        Buffer.from('{ "name": "__REPOSITORY_NAME__" }\n'),
        Buffer.from([0xff, 0xfe, 0x0a]),
      ]),
    );
    await bootstrapRow({ ...request, lockfile: bytes });
    expect(new Uint8Array(readFileSync(join(destination, "bun.lock")))).toEqual(
      bytes,
    );
  });

  test("a Pin from a local clone names the clone's real path as a git address, at the commit in full", async () => {
    const { destination, request } = run();
    await bootstrapRow({ ...request, kernelFrom: "clone" });
    const { dependencies } = generatedJson(destination, "package.json") as {
      dependencies: Record<string, string>;
    };
    expect(dependencies).toEqual({
      "agent-cli-kernel": `git+${pathToFileURL(realpathSync(request.kernel.repository)).href}#${request.kernel.commit}`,
    });
  });

  test("supplied bytes the caller changes after the call reach the generated repository as they were given", async () => {
    const { destination, request } = run();
    const bytes = new Uint8Array(Buffer.from("as given\n"));
    const made = bootstrapRow({ ...request, lockfile: bytes });
    bytes.fill(0x78);
    await made;
    expect(readFileSync(join(destination, "bun.lock"), "utf8")).toBe(
      "as given\n",
    );
  });

  test("a kernel seam the caller changes after the call leaves the Pin at the commit the kernel reader checked", async () => {
    const { destination, request } = run();
    const kernel = { ...request.kernel };
    const checked = kernel.commit;
    const made = bootstrapRow({ ...request, kernel, kernelFrom: "clone" });
    kernel.commit = "f".repeat(40);
    await made;
    const { dependencies } = generatedJson(destination, "package.json") as {
      dependencies: Record<string, string>;
    };
    expect(dependencies["agent-cli-kernel"]).toEndWith(`#${checked}`);
  });
});
