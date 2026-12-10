import { expect, test } from "bun:test";
import { main } from "../../../src/template-upgrade/template-upgrade.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { trialBase } from "../../support/kernel-sibling.ts";
import { streamWrites } from "../../support/stream-writes.ts";

const folder = ownedFolders();
const captureStream = streamWrites();
const KERNEL_PIN = `github:nathanvale/agent-cli-kernel#${trialBase}`;

function catalogRepository(manifest: Record<string, unknown>): string {
  const repository = folder("upgrade-default-catalog-");
  initRepository(repository);
  const stamp = {
    name: "demo-workspace",
    templateRevision: git(ROOT, "rev-parse", "HEAD"),
    templateDirty: false,
    sourcePacket: "/abs/packet",
  };
  commitIn(repository, "initial", {
    ".template.json": `${JSON.stringify(stamp, null, 2)}\n`,
    "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
  });
  return repository;
}

test("plan refuses the kernel listed in both catalog and catalogs.default as repository_pin_invalid, naming both entries", async () => {
  const repository = catalogRepository({
    name: "demo-workspace",
    workspaces: ["packages/*"],
    catalog: { "agent-cli-kernel": KERNEL_PIN },
    catalogs: { default: { "agent-cli-kernel": KERNEL_PIN } },
    dependencies: { "agent-cli-kernel": "catalog:default" },
  });
  const stdout = captureStream(process.stdout);
  const stderr = captureStream(process.stderr);

  const exit = await main(["plan", "--repository", repository, "--json"], {
    templateRoot: ROOT,
    env: gitEnv,
  });

  expect({ exit, stdout: stdout() }).toEqual({ exit: 2, stdout: "" });
  expect(JSON.parse(stderr())).toEqual({
    schemaVersion: 1,
    status: "refused",
    error: {
      code: "repository_pin_invalid",
      message:
        'HEAD:package.json lists "agent-cli-kernel" in both catalog and catalogs.default, which Bun refuses',
      repair:
        'keep "agent-cli-kernel" in only one of catalog and catalogs.default of package.json, pinned to a full 40-character commit (#<40-hex>) and commit it',
      retrySafe: true,
    },
  });
});
