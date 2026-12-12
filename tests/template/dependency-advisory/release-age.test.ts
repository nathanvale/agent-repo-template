import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startPackageSource } from "../../support/package-source.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { shouldSkipLoopback } from "../../support/loopback-connect-probe.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const skipLoopback = await shouldSkipLoopback();
const day = 24 * 60 * 60 * 1000;

function installedVersion(root: string): string {
  const manifest: unknown = JSON.parse(
    readFileSync(join(root, "node_modules/young-package/package.json"), "utf8"),
  );
  return String(Reflect.get(Object(manifest), "version"));
}

async function bunIn(
  root: string,
  args: readonly string[],
  registry: string,
): Promise<void> {
  const ran = Bun.spawn([process.execPath, ...args, "--ignore-scripts"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, BUN_CONFIG_REGISTRY: registry },
  });
  const [stderr] = await Promise.all([
    new Response(ran.stderr).text(),
    ran.exited,
  ]);
  expect(stderr).not.toContain("error:");
}

function fixtureRoot(bunfig: string): string {
  const root = folder("release-age-");
  write(
    root,
    "package.json",
    JSON.stringify({
      name: "release-age-fixture",
      private: true,
      dependencies: { "young-package": "^1.0.0" },
    }),
  );
  write(root, "bunfig.toml", bunfig);
  return root;
}

async function install(bunfig: string, registry: string): Promise<string> {
  const root = fixtureRoot(bunfig);
  await bunIn(root, ["install"], registry);
  return installedVersion(root);
}

describe.skipIf(skipLoopback)(
  "the Release-age wait, needs-loopback [skip: the sandbox refuses loopback connections]",
  () => {
    const registry = skipLoopback
      ? undefined
      : startPackageSource("young-package", [
          { version: "1.0.0", publishedAt: new Date(Date.now() - 30 * day) },
          { version: "1.1.0", publishedAt: new Date() },
        ]);
    afterAll(() => registry?.stop());
    const repositoryBunfig = readFileSync(
      join(repository, "bunfig.toml"),
      "utf8",
    );

    test("a version a local registry published just now is not installed under the repository's bunfig.toml", async () => {
      expect(await install(repositoryBunfig, registry?.url ?? "")).toBe(
        "1.0.0",
      );
    }, 60_000);

    test("the same version is installed when the wait is absent, so the control is live", async () => {
      expect(
        await install(
          repositoryBunfig.replace(/^minimumReleaseAge = .*\n/mu, ""),
          registry?.url ?? "",
        ),
      ).toBe("1.1.0");
    }, 60_000);

    test("a generated repository's bunfig.toml holds the same wait", async () => {
      expect(
        await install(
          readFileSync(
            join(repository, "generated-repository/settings/bunfig.toml"),
            "utf8",
          ),
          registry?.url ?? "",
        ),
      ).toBe("1.0.0");
    }, 60_000);

    test("a lockfile that records the old version keeps it under bun install with the exclusion, and moves under bun update with it", async () => {
      const root = fixtureRoot(repositoryBunfig);
      const url = registry?.url ?? "";
      const exclusion = "--minimum-release-age-excludes=young-package";
      await bunIn(root, ["install"], url);
      await bunIn(root, ["install", exclusion], url);
      expect(installedVersion(root)).toBe("1.0.0");
      await bunIn(root, ["update", "young-package", exclusion], url);
      expect(installedVersion(root)).toBe("1.1.0");
    }, 60_000);
  },
);
