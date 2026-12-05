import { expect, test } from "bun:test";
import { CliError } from "../../../src/cli-error.ts";
import { TEMPLATE_UPGRADE_FLOOR } from "../../../src/template-upgrade-git.ts";
import { resolveTemplateUpgradeInputs } from "../../../src/template-upgrade-inputs.ts";
import {
  type KernelPinSource,
  resolveKernelPin,
} from "../../../src/template-upgrade-kernel-pin.ts";
import { main } from "../../../src/template-upgrade.ts";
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
const DEFAULT_KERNEL_PIN = `github:nathanvale/agent-cli-kernel#${trialBase}`;

function makeTemplateHistory() {
  return {
    templateRoot: ROOT,
    baseCommit: TEMPLATE_UPGRADE_FLOOR,
    targetCommit: git(ROOT, "rev-parse", "HEAD"),
  };
}

function makeWorkspaceRepository(
  templateRevision: string,
  manifest: Record<string, unknown>,
) {
  const repository = folder("upgrade-catalog-repo-");
  initRepository(repository);
  const stamp = {
    name: "demo-workspace",
    templateRevision,
    templateDirty: false,
    sourcePacket: "/abs/packet",
  };
  commitIn(repository, "initial", {
    ".template.json": `${JSON.stringify(stamp, null, 2)}\n`,
    "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
  });
  return repository;
}

function captureCliError(run: () => unknown): CliError {
  try {
    run();
  } catch (error) {
    if (error instanceof CliError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected a CliError refusal.");
}

function hexCommit(seed: number): string {
  const digits = "0123456789abcdef";
  let result = "";
  for (let index = 0; index < 40; index += 1) {
    result += digits[(seed * 7 + index * 3) % 16];
  }
  return result;
}

function resolveManifest(manifest: Record<string, unknown>) {
  return resolveKernelPin(new Map(Object.entries(manifest)));
}

test("plan reads the kernel Pin through workspaces.catalog when dependencies.agent-cli-kernel is catalog:", async () => {
  const { templateRoot, targetCommit } = makeTemplateHistory();
  const repository = makeWorkspaceRepository(targetCommit, {
    name: "demo-workspace",
    workspaces: {
      packages: ["packages/*"],
      catalog: { "agent-cli-kernel": DEFAULT_KERNEL_PIN },
    },
    dependencies: { "agent-cli-kernel": "catalog:" },
  });
  const stdout = captureStream(process.stdout);
  const stderr = captureStream(process.stderr);

  const planExit = await main(["plan", "--repository", repository, "--json"], {
    templateRoot,
    env: gitEnv,
  });

  expect(planExit).toBe(0);
  expect(stderr()).toBe("");
  expect(JSON.parse(stdout())).toMatchObject({
    action: "plan",
    status: "up-to-date",
    baseCommit: targetCommit,
    targetCommit,
  });

  const inputs = resolveTemplateUpgradeInputs({
    templateRoot,
    repository,
    targetRef: "HEAD",
    env: gitEnv,
  });
  expect(inputs.repositoryPinnedCommit).toBe(trialBase);
});

test("resolveTemplateUpgradeInputs reads a named catalog Pin and refuses when the named catalog is missing", () => {
  const { templateRoot, baseCommit, targetCommit } = makeTemplateHistory();
  const withNamedCatalog = makeWorkspaceRepository(baseCommit, {
    name: "demo-workspace",
    workspaces: {
      packages: ["packages/*"],
      catalogs: { kernel: { "agent-cli-kernel": DEFAULT_KERNEL_PIN } },
    },
    dependencies: { "agent-cli-kernel": "catalog:kernel" },
  });

  const inputs = resolveTemplateUpgradeInputs({
    templateRoot,
    repository: withNamedCatalog,
    targetRef: targetCommit,
    env: gitEnv,
  });
  expect(inputs.repositoryPinnedCommit).toBe(trialBase);

  const missingNamedCatalog = makeWorkspaceRepository(baseCommit, {
    name: "demo-workspace",
    workspaces: { packages: ["packages/*"], catalogs: {} },
    dependencies: { "agent-cli-kernel": "catalog:kernel" },
  });

  const refusal = captureCliError(() =>
    resolveTemplateUpgradeInputs({
      templateRoot,
      repository: missingNamedCatalog,
      targetRef: targetCommit,
      env: gitEnv,
    }),
  );
  expect(refusal.code).toBe("repository_pin_missing");
  expect(refusal.message).toContain("workspaces.catalogs.kernel");
  expect(refusal.message).toContain("agent-cli-kernel");
  expect(refusal.repair).toContain("workspaces.catalogs.kernel");
});

test("refuses a catalog entry that is not a full 40-character commit and names the catalog entry in the refusal and Repair", () => {
  const { templateRoot, baseCommit, targetCommit } = makeTemplateHistory();
  const repository = makeWorkspaceRepository(baseCommit, {
    name: "demo-workspace",
    workspaces: {
      packages: ["packages/*"],
      catalog: {
        "agent-cli-kernel": "github:nathanvale/agent-cli-kernel#main",
      },
    },
    dependencies: { "agent-cli-kernel": "catalog:" },
  });

  const refusal = captureCliError(() =>
    resolveTemplateUpgradeInputs({
      templateRoot,
      repository,
      targetRef: targetCommit,
      env: gitEnv,
    }),
  );
  expect(refusal.code).toBe("repository_pin_invalid");
  expect(refusal.message).toContain('workspaces.catalog["agent-cli-kernel"]');
  expect(refusal.message).toContain("github:nathanvale/agent-cli-kernel#main");
  expect(refusal.repair).toContain("workspaces.catalog");
  expect(refusal.repair).toContain("40-character");
});

test("direct invalid Pin refusal wording stays unchanged word for word", () => {
  const { templateRoot, baseCommit, targetCommit } = makeTemplateHistory();
  const repository = makeWorkspaceRepository(baseCommit, {
    name: "demo-direct",
    dependencies: {
      "agent-cli-kernel": "github:nathanvale/agent-cli-kernel#main",
    },
  });

  const refusal = captureCliError(() =>
    resolveTemplateUpgradeInputs({
      templateRoot,
      repository,
      targetRef: targetCommit,
      env: gitEnv,
    }),
  );
  expect(refusal.code).toBe("repository_pin_invalid");
  expect(refusal.message).toBe(
    'HEAD:package.json dependency "agent-cli-kernel" ("github:nathanvale/agent-cli-kernel#main") is not pinned to a full 40-character commit',
  );
  expect(refusal.repair).toBe(
    'pin "agent-cli-kernel" to a full 40-character commit (#<40-hex>) in package.json and commit it',
  );
});

function validPlacementsFor(
  pin: string,
  catalogNames: readonly string[],
): { manifest: Record<string, unknown>; expectedSource: KernelPinSource }[] {
  const fallbackPin = `github:nathanvale/agent-cli-kernel#${"0".repeat(40)}`;
  const cases: {
    manifest: Record<string, unknown>;
    expectedSource: KernelPinSource;
  }[] = [
    {
      manifest: { dependencies: { "agent-cli-kernel": pin } },
      expectedSource: { kind: "dependency" },
    },
    {
      manifest: {
        workspaces: {
          packages: ["packages/*"],
          catalog: { "agent-cli-kernel": pin },
        },
        dependencies: { "agent-cli-kernel": "catalog:" },
      },
      expectedSource: { kind: "catalog", location: "workspaces.catalog" },
    },
    {
      manifest: {
        workspaces: ["packages/*"],
        catalog: { "agent-cli-kernel": pin },
        dependencies: { "agent-cli-kernel": "catalog:" },
      },
      expectedSource: { kind: "catalog", location: "catalog" },
    },
    {
      manifest: {
        workspaces: {
          packages: ["packages/*"],
          catalog: { "agent-cli-kernel": pin },
        },
        catalog: { "agent-cli-kernel": fallbackPin },
        dependencies: { "agent-cli-kernel": "catalog:" },
      },
      expectedSource: { kind: "catalog", location: "workspaces.catalog" },
    },
  ];
  for (const name of catalogNames) {
    cases.push(
      {
        manifest: {
          workspaces: {
            packages: ["packages/*"],
            catalogs: { [name]: { "agent-cli-kernel": pin } },
          },
          dependencies: { "agent-cli-kernel": `catalog:${name}` },
        },
        expectedSource: {
          kind: "catalog",
          location: `workspaces.catalogs.${name}`,
        },
      },
      {
        manifest: {
          workspaces: ["packages/*"],
          catalogs: { [name]: { "agent-cli-kernel": pin } },
          dependencies: { "agent-cli-kernel": `catalog:${name}` },
        },
        expectedSource: { kind: "catalog", location: `catalogs.${name}` },
      },
      {
        manifest: {
          workspaces: {
            packages: ["packages/*"],
            catalogs: { [name]: { "agent-cli-kernel": pin } },
          },
          catalogs: { [name]: { "agent-cli-kernel": fallbackPin } },
          dependencies: { "agent-cli-kernel": `catalog:${name}` },
        },
        expectedSource: {
          kind: "catalog",
          location: `workspaces.catalogs.${name}`,
        },
      },
    );
  }
  return cases;
}

test("property-style: resolves direct, default catalog, and named catalog specifiers across workspaces and top-level locations", () => {
  const { templateRoot, baseCommit, targetCommit } = makeTemplateHistory();
  const catalogNames = ["kernel", "tooling", "core-deps"];
  for (const seed of [1, 2, 3]) {
    const pin = `github:nathanvale/agent-cli-kernel#${hexCommit(seed)}`;
    for (const entry of validPlacementsFor(pin, catalogNames)) {
      expect(resolveManifest(entry.manifest)).toEqual({
        status: "resolved",
        value: pin,
        source: entry.expectedSource,
      });
    }
  }
  for (const manifest of [
    {
      name: "top-default",
      workspaces: ["packages/*"],
      catalog: { "agent-cli-kernel": DEFAULT_KERNEL_PIN },
      dependencies: { "agent-cli-kernel": "catalog:" },
    },
    {
      name: "top-named",
      workspaces: ["packages/*"],
      catalogs: { kernel: { "agent-cli-kernel": DEFAULT_KERNEL_PIN } },
      dependencies: { "agent-cli-kernel": "catalog:kernel" },
    },
  ]) {
    const repo = makeWorkspaceRepository(baseCommit, manifest);
    const inputs = resolveTemplateUpgradeInputs({
      templateRoot,
      repository: repo,
      targetRef: targetCommit,
      env: gitEnv,
    });
    expect(inputs.repositoryPinnedCommit).toBe(trialBase);
  }
});

test("property-style: classifies missing entries and non-commit catalog specifiers with their source location", () => {
  const { templateRoot, baseCommit, targetCommit } = makeTemplateHistory();
  const invalidSpecifiers: unknown[] = [
    "github:nathanvale/agent-cli-kernel#main",
    "github:nathanvale/agent-cli-kernel#v1.2.3",
    "github:nathanvale/agent-cli-kernel#c084594",
    `github:nathanvale/agent-cli-kernel#${"a".repeat(39)}`,
    `github:nathanvale/agent-cli-kernel#${"a".repeat(41)}`,
    `github:nathanvale/agent-cli-kernel#${"A".repeat(40)}`,
    "catalog:",
    "",
    42,
    null,
  ];
  for (const bad of invalidSpecifiers) {
    expect(
      resolveManifest({
        workspaces: {
          packages: ["packages/*"],
          catalog: { "agent-cli-kernel": bad },
        },
        dependencies: { "agent-cli-kernel": "catalog:" },
      }),
    ).toEqual({
      status: "resolved",
      value: bad,
      source: { kind: "catalog", location: "workspaces.catalog" },
    });
    expect(
      resolveManifest({
        workspaces: ["packages/*"],
        catalog: { "agent-cli-kernel": bad },
        dependencies: { "agent-cli-kernel": "catalog:" },
      }),
    ).toEqual({
      status: "resolved",
      value: bad,
      source: { kind: "catalog", location: "catalog" },
    });
  }

  const invalidNamedRepo = makeWorkspaceRepository(baseCommit, {
    name: "bad-top-named",
    workspaces: ["packages/*"],
    catalogs: {
      kernel: {
        "agent-cli-kernel": "github:nathanvale/agent-cli-kernel#v1.0.0",
      },
    },
    dependencies: { "agent-cli-kernel": "catalog:kernel" },
  });
  const refusal = captureCliError(() =>
    resolveTemplateUpgradeInputs({
      templateRoot,
      repository: invalidNamedRepo,
      targetRef: targetCommit,
      env: gitEnv,
    }),
  );
  expect(refusal.code).toBe("repository_pin_invalid");
  expect(refusal.message).toContain('catalogs.kernel["agent-cli-kernel"]');
  expect(refusal.repair).toContain("catalogs.kernel");

  const missingCases: {
    manifest: Record<string, unknown>;
    expectedSource: KernelPinSource;
  }[] = [
    { manifest: {}, expectedSource: { kind: "dependency" } },
    { manifest: { dependencies: {} }, expectedSource: { kind: "dependency" } },
    {
      manifest: {
        workspaces: ["packages/*"],
        dependencies: { "agent-cli-kernel": "catalog:" },
      },
      expectedSource: { kind: "catalog", location: "workspaces.catalog" },
    },
    {
      manifest: {
        workspaces: { packages: ["packages/*"], catalog: {} },
        dependencies: { "agent-cli-kernel": "catalog:" },
      },
      expectedSource: { kind: "catalog", location: "workspaces.catalog" },
    },
    {
      manifest: {
        workspaces: ["packages/*"],
        catalog: {},
        dependencies: { "agent-cli-kernel": "catalog:" },
      },
      expectedSource: { kind: "catalog", location: "catalog" },
    },
    {
      manifest: {
        workspaces: { packages: ["packages/*"], catalogs: {} },
        dependencies: { "agent-cli-kernel": "catalog:kernel" },
      },
      expectedSource: {
        kind: "catalog",
        location: "workspaces.catalogs.kernel",
      },
    },
    {
      manifest: {
        workspaces: ["packages/*"],
        catalogs: {},
        dependencies: { "agent-cli-kernel": "catalog:kernel" },
      },
      expectedSource: { kind: "catalog", location: "catalogs.kernel" },
    },
    {
      manifest: {
        workspaces: { packages: ["packages/*"], catalog: "not-an-object" },
        dependencies: { "agent-cli-kernel": "catalog:" },
      },
      expectedSource: { kind: "catalog", location: "workspaces.catalog" },
    },
  ];
  for (const missingCase of missingCases) {
    expect(resolveManifest(missingCase.manifest)).toEqual({
      status: "missing",
      source: missingCase.expectedSource,
    });
  }
});
