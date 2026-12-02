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

async function install(bunfig: string, registry: string): Promise<string> {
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
  const ran = Bun.spawn([process.execPath, "install", "--ignore-scripts"], {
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
  return installedVersion(root);
}

describe.skipIf(skipLoopback)("the Release-age wait, needs-loopback", () => {
  const registry = startPackageSource("young-package", [
    { version: "1.0.0", publishedAt: new Date(Date.now() - 30 * day) },
    { version: "1.1.0", publishedAt: new Date() },
  ]);
  afterAll(() => registry.stop());
  const repositoryBunfig = readFileSync(
    join(repository, "bunfig.toml"),
    "utf8",
  );

  test("a version a local registry published just now is not installed under the repository's bunfig.toml", async () => {
    expect(await install(repositoryBunfig, registry.url)).toBe("1.0.0");
  }, 60_000);

  test("the same version is installed when the wait is absent, so the control is live", async () => {
    expect(
      await install(
        repositoryBunfig.replace(/^minimumReleaseAge = .*\n/mu, ""),
        registry.url,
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
        registry.url,
      ),
    ).toBe("1.0.0");
  }, 60_000);
});
