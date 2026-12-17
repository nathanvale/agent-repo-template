import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { pendingCommand } from "../../../src/pending/command.ts";
import {
  repoSettingsApplyCommand,
  repoSettingsCommand,
} from "../../../src/repository-settings/command.ts";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import type { SettingsSeam } from "../../../src/repository-settings/github-seam.ts";
import { planRepositorySettings } from "../../../src/repository-settings/settings-apply.ts";
import { readSettingsDefinition } from "../../../src/repository-settings/settings-definition.ts";
import { readLiveSettings } from "../../../src/repository-settings/settings-read.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { applyRepositorySettings } from "../../support/shipped-repo-settings.ts";

const folder = ownedFolders();
const fixturesDir = join(
  ROOT,
  "tests",
  "template",
  "repository-settings",
  "fixtures",
);
const privateSlug = {
  repositoryOwner: "nathanvale",
  name: "private-personal-repo",
};
const templateDefinition = readSettingsDefinition(ROOT);

function loadFixture(name: string): FixtureState {
  // SAFETY: recorded test fixture JSON conforms to FixtureState.
  return JSON.parse(
    readFileSync(join(fixturesDir, name), "utf8"),
  ) as FixtureState;
}

function privateNullFixture(
  baseFixture = "template-settings.json",
): FixtureState {
  const state = loadFixture(baseFixture);
  state.repository["private"] = true;
  state.repository["permissions"] = { admin: true, push: true, pull: true };
  state.repository["security_and_analysis"] = null;
  return state;
}

function recordingSeam(state: FixtureState): {
  readonly seam: SettingsSeam;
  readonly writes: {
    readonly method: string;
    readonly endpoint: string;
    readonly payload: unknown;
  }[];
} {
  const inner = createFixtureSeam(state);
  const writes: {
    readonly method: string;
    readonly endpoint: string;
    readonly payload: unknown;
  }[] = [];
  return {
    writes,
    seam: {
      request: async (method, endpoint, payload) => {
        if (method !== "GET") {
          writes.push({ method, endpoint, payload });
          if (
            method === "PATCH" &&
            /^\/repos\/[^/]+\/[^/]+$/.test(endpoint) &&
            typeof payload === "object" &&
            payload !== null &&
            Object.hasOwn(payload, "security_and_analysis")
          ) {
            return {
              status: 422,
              body: {
                message:
                  "Secret scanning is not available on this private repository plan.",
              },
              message:
                "Secret scanning is not available on this private repository plan.",
            };
          }
        }
        return await inner.request(method, endpoint, payload);
      },
    },
  };
}

function buildApplyRunner(seam: SettingsSeam) {
  const stateRoot = join(folder("repo-settings-private-state-"), "state");
  const state = stateAddon({ root: stateRoot, report: pendingIdentity });
  const contract = contractFor({
    cli: "bun-typescript-template",
    commands: [
      pendingCommand(state, stateRoot),
      repoSettingsCommand(seam),
      repoSettingsApplyCommand(state, seam),
    ] as const,
    causes: cliCauses,
    state: state.descriptor,
    installedAddons: ["state"],
  });
  return runInProcess(contract, { emergencyRecord: state.emergencyRecord });
}

test("private admin repository with null security_and_analysis reads explicitly as unavailable, warns in plan, and skips writes when matching", async () => {
  const state = privateNullFixture();
  const { seam, writes } = recordingSeam(state);

  const live = await readLiveSettings(seam, privateSlug, templateDefinition);
  expect(live.ok).toBe(true);
  if (!live.ok) return;
  expect(live.live.repository.secret_scanning).toBe("unavailable");
  expect(live.live.repository.secret_scanning_push_protection).toBe(
    "unavailable",
  );

  const planned = await planRepositorySettings(ROOT, seam, privateSlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.securityAnalysisAvailable).toBe(false);
  expect(planned.plan.differences).toEqual([]);
  expect(
    planned.plan.warnings.some(
      (warning) =>
        warning.includes("repository.secret_scanning") &&
        warning.includes("repository.secret_scanning_push_protection") &&
        warning.toLowerCase().includes("unavailable"),
    ),
  ).toBe(true);
  expect(writes).toEqual([]);

  const applied = await applyRepositorySettings(ROOT, seam, privateSlug);
  expect(applied.ok).toBe(true);
  if (!applied.ok) return;
  expect(applied.applied).toBe(0);
  expect(applied.plan.differences).toEqual([]);
  expect(applied.plan.warnings.length).toBeGreaterThan(0);
  expect(writes).toEqual([]);
});

test("private admin repository with null security_and_analysis plans other drift and omits security_and_analysis from PATCH on apply", async () => {
  const state = privateNullFixture("settings-drift.json");
  const { seam, writes } = recordingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, privateSlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  const fields = planned.plan.differences.map((diff) => diff.field);
  expect(fields).not.toContain("repository.secret_scanning");
  expect(fields).not.toContain("repository.secret_scanning_push_protection");
  expect(fields).toContain("repository.allow_merge_commit");
  expect(fields).toContain("security.automated_security_fixes");
  expect(fields).toContain("actions.artifact_and_log_retention_days");
  expect(fields).toContain("ruleset.main");
  expect(
    planned.plan.warnings.some((warning) =>
      warning.toLowerCase().includes("unavailable"),
    ),
  ).toBe(true);

  const applied = await applyRepositorySettings(ROOT, seam, privateSlug);
  expect(applied.ok).toBe(true);
  if (!applied.ok) return;
  expect(applied.applied).toBe(planned.plan.differences.length);
  expect(applied.plan.differences).toEqual([]);

  const repoPatches = writes.filter(
    (write) =>
      write.method === "PATCH" &&
      write.endpoint === "/repos/nathanvale/private-personal-repo",
  );
  expect(repoPatches.length).toBe(1);
  const patchPayload = repoPatches[0]?.payload;
  expect(typeof patchPayload).toBe("object");
  expect(patchPayload).not.toBeNull();
  if (typeof patchPayload === "object" && patchPayload !== null) {
    expect(Object.hasOwn(patchPayload, "security_and_analysis")).toBe(false);
    expect(Reflect.get(patchPayload, "allow_merge_commit")).toBe(false);
  }
  expect(state.repository["security_and_analysis"]).toBeNull();
});

test("private admin repository with null security_and_analysis skips PATCH when only non-repository settings differ and succeeds through the CLI apply command", async () => {
  const state = privateNullFixture();
  state.artifact_and_log_retention = { days: 90 };
  const { seam, writes } = recordingSeam(state);

  const run = buildApplyRunner(seam);
  const applied = await run([
    "repo-settings",
    "apply",
    "--root",
    ROOT,
    "--repo",
    "nathanvale/private-personal-repo",
  ]);
  expect(applied).toMatchObject({
    exitCode: 0,
    envelope: {
      result: {
        outcome: "success",
        causeCode: "SUCCESS_COMPLETED",
        transactionState: "completed",
        data: {
          repo: "nathanvale/private-personal-repo",
          applied: 1,
        },
      },
    },
  });
  expect(
    writes.some(
      (write) =>
        write.method === "PATCH" &&
        write.endpoint === "/repos/nathanvale/private-personal-repo",
    ),
  ).toBe(false);
  expect(writes).toEqual([
    {
      method: "PUT",
      endpoint:
        "/repos/nathanvale/private-personal-repo/actions/permissions/artifact-and-log-retention",
      payload: { days: 30 },
    },
  ]);
});

test("public null, private non-admin null, missing, and malformed security_and_analysis objects still refuse with unreadable-field", async () => {
  const cases: {
    readonly label: string;
    readonly mutate: (state: FixtureState) => void;
    readonly expectedField: string;
  }[] = [
    {
      label: "public repository with null security_and_analysis",
      mutate: (state) => {
        state.repository["private"] = false;
        state.repository["permissions"] = {
          admin: true,
          push: true,
          pull: true,
        };
        state.repository["security_and_analysis"] = null;
      },
      expectedField: "security_and_analysis.secret_scanning.status",
    },
    {
      label: "private non-admin repository with null security_and_analysis",
      mutate: (state) => {
        state.repository["private"] = true;
        state.repository["permissions"] = {
          admin: false,
          push: true,
          pull: true,
        };
        state.repository["security_and_analysis"] = null;
      },
      expectedField: "security_and_analysis.secret_scanning.status",
    },
    {
      label: "private admin repository with missing security_and_analysis",
      mutate: (state) => {
        state.repository["private"] = true;
        state.repository["permissions"] = {
          admin: true,
          push: true,
          pull: true,
        };
        delete state.repository["security_and_analysis"];
      },
      expectedField: "security_and_analysis.secret_scanning.status",
    },
    {
      label: "private admin repository with empty security_and_analysis object",
      mutate: (state) => {
        state.repository["private"] = true;
        state.repository["permissions"] = {
          admin: true,
          push: true,
          pull: true,
        };
        state.repository["security_and_analysis"] = {};
      },
      expectedField: "security_and_analysis.secret_scanning.status",
    },
    {
      label:
        "private admin repository with missing push protection status in security_and_analysis",
      mutate: (state) => {
        state.repository["private"] = true;
        state.repository["permissions"] = {
          admin: true,
          push: true,
          pull: true,
        };
        state.repository["security_and_analysis"] = {
          secret_scanning: { status: "enabled" },
        };
      },
      expectedField:
        "security_and_analysis.secret_scanning_push_protection.status",
    },
    {
      label: "private admin repository with invalid secret_scanning status",
      mutate: (state) => {
        state.repository["private"] = true;
        state.repository["permissions"] = {
          admin: true,
          push: true,
          pull: true,
        };
        state.repository["security_and_analysis"] = {
          secret_scanning: { status: "unknown" },
          secret_scanning_push_protection: { status: "enabled" },
        };
      },
      expectedField: "security_and_analysis.secret_scanning.status",
    },
  ];

  for (const testCase of cases) {
    const state = loadFixture("template-settings.json");
    testCase.mutate(state);
    const result = await readLiveSettings(
      createFixtureSeam(state),
      privateSlug,
      templateDefinition,
    );
    expect(result.ok, testCase.label).toBe(false);
    if (!result.ok) {
      expect(result.kind, testCase.label).toBe("unreadable-field");
      expect(result.message, testCase.label).toContain(testCase.expectedField);
    }
  }
});
