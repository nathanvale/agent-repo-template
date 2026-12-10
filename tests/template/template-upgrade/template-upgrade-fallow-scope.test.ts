import { expect, test } from "bun:test";
import { classifyTemplateUpgradeGateFailure } from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, initRepository } from "../../support/git-fixture.ts";

const folder = ownedFolders();

function fallowScopeRepository(manifest: object): string {
  const repo = folder("fallow-scope-");
  initRepository(repo);
  commitIn(repo, "base", {
    "package.json": JSON.stringify(manifest),
    "packages/demo/package.json": JSON.stringify({ name: "demo" }),
    "packages/demo/src/index.ts": "export const demo = 1;\n",
  });
  return repo;
}

function classifyPathlessFallowFindings(worktree: string, path: string) {
  const predated = (code: string, message: string) => ({
    gate: "fallow" as const,
    code,
    path,
    message,
  });
  return classifyTemplateUpgradeGateFailure({
    rows: [
      {
        path: ".fallowrc.json",
        ownerLabel: "shared" as const,
        outcome: "take" as const,
      },
    ],
    dependencyChanges: [],
    checkCommandOutput: `${JSON.stringify({
      kind: "combined",
      gate_outcomes: {
        "health-findings": { status: "fail", enforced: true },
      },
      dupes: { clone_groups: [{ instances: [] }] },
      health: { findings: [{ name: "tangled" }] },
    })}\n`,
    worktree,
    exitCode: 1,
    timedOut: false,
    signalCode: null,
    predatedProblems: [
      predated("duplicate-code", `duplicate code group in ${path}`),
      predated("complexity", "complexity finding in tangled"),
    ],
  });
}

test("the upgrade's Fallow gate scope names each Workspace package's src/ for a finding with no path, and root src/ in a one-package repository", () => {
  const workspace = fallowScopeRepository({
    name: "demo-workspace",
    private: true,
    workspaces: ["packages/*"],
  });
  expect(
    classifyPathlessFallowFindings(workspace, "packages/demo/src")?.problems,
  ).toEqual([
    {
      gate: "fallow",
      code: "duplicate-code",
      path: "packages/demo/src",
      message: "duplicate code group in packages/demo/src",
    },
    {
      gate: "fallow",
      code: "complexity",
      path: "packages/demo/src",
      message: "complexity finding in tangled",
    },
  ]);

  const onePackage = fallowScopeRepository({ name: "one-package" });
  expect(
    classifyPathlessFallowFindings(onePackage, "src")?.problems.map(
      (problem) => problem.path,
    ),
  ).toEqual(["src", "src"]);
});
