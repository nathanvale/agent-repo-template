import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import type { SettingsSeam } from "../../../src/repository-settings/github-seam.ts";
import {
  planRepositorySettings,
  type SettingsRefusal,
} from "../../../src/repository-settings/settings-apply.ts";
import { applyRepositorySettings } from "../../support/shipped-repo-settings.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";

const fixturesDir = join(
  ROOT,
  "tests",
  "template",
  "repository-settings",
  "fixtures",
);
const throwawaySlug = { repositoryOwner: "nathanvale", name: "throwaway-repo" };

function loadFixture(name: string): FixtureState {
  // SAFETY: recorded test fixture JSON conforms to FixtureState.
  return JSON.parse(
    readFileSync(join(fixturesDir, name), "utf8"),
  ) as FixtureState;
}

function trackingSeam(state: FixtureState): {
  readonly seam: SettingsSeam;
  readonly writes: { method: string; endpoint: string }[];
} {
  const inner = createFixtureSeam(state);
  const writes: { method: string; endpoint: string }[] = [];
  return {
    writes,
    seam: {
      request: async (method, endpoint, payload) => {
        if (method !== "GET") writes.push({ method, endpoint });
        return await inner.request(method, endpoint, payload);
      },
    },
  };
}

function driftedStateWithRuleset(
  overrides: Record<string, unknown>,
): FixtureState {
  const state = loadFixture("settings-drift.json");
  const [templateRuleset] =
    loadFixture("template-settings.json").rulesets ?? [];
  if (templateRuleset === undefined)
    throw new Error("template-settings.json fixture has no ruleset");
  state.rulesets = [{ ...templateRuleset, ...overrides }];
  return state;
}

test("plan and apply refuse a candidate ruleset under another name, naming it, and write nothing", async () => {
  const state = driftedStateWithRuleset({ id: 28216365, name: "main branch" });
  const { seam, writes } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);

  const expected: SettingsRefusal = {
    ok: false,
    kind: "candidate-ruleset",
    message:
      'No ruleset named "main" on nathanvale/throwaway-repo, but ruleset "main branch" (id 28216365) has the same target and conditions; repo-settings will not adopt it or create a second ruleset beside it.',
    repair:
      'rename ruleset "main branch" (id 28216365) to "main" so the next run updates it, or delete it, then rerun bun run repo-settings.',
  };
  expect(planned).toEqual(expected);
  expect(applied).toEqual(expected);
  expect(writes).toEqual([]);
});

test("a candidate ruleset renamed to the wanted name is updated in place, not created beside", async () => {
  const state = driftedStateWithRuleset({
    id: 28216365,
    name: "main",
    enforcement: "evaluate",
  });
  const { seam, writes } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("update");
  expect(planned.plan.matchedRulesetId).toBe(28216365);

  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(applied.ok).toBe(true);
  const rulesetWrites = writes.filter((write) =>
    write.endpoint.includes("/rulesets"),
  );
  expect(rulesetWrites).toEqual([
    {
      method: "PUT",
      endpoint: "/repos/nathanvale/throwaway-repo/rulesets/28216365",
    },
  ]);
  expect(state.rulesets?.map((ruleset) => ruleset["id"])).toEqual([28216365]);
});

test("a ruleset under another name with other conditions is no candidate, so the wanted ruleset is still created", async () => {
  const state = driftedStateWithRuleset({
    id: 28216365,
    name: "release branches",
    conditions: {
      ref_name: { include: ["refs/heads/release/*"], exclude: [] },
    },
  });
  const { seam, writes } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("create");

  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(applied.ok).toBe(true);
  expect(
    writes.filter((write) => write.endpoint.includes("/rulesets")),
  ).toEqual([
    { method: "POST", endpoint: "/repos/nathanvale/throwaway-repo/rulesets" },
  ]);
});

test("a ruleset with matching include but different exclude is not a candidate", async () => {
  const state = driftedStateWithRuleset({
    id: 28216366,
    name: "excluding-main",
    conditions: {
      ref_name: { include: ["~DEFAULT_BRANCH"], exclude: ["refs/heads/main"] },
    },
  });
  const { seam } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("create");
});

test("a malformed candidate ruleset detail is refused as unreadable-field via checkLiveRuleset", async () => {
  const state = driftedStateWithRuleset({
    id: 28216367,
    name: "broken-candidate",
    bypass_actors: [null],
  });
  const { seam, writes } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("unreadable-field");
  expect(planned.message).toContain("ruleset.bypass_actors");
  expect(planned.repair.length).toBeGreaterThan(0);
  expect(writes).toEqual([]);
});

test("an unrelated push ruleset without conditions.ref_name is skipped while malformed branch candidates still refuse", async () => {
  const state = loadFixture("settings-drift.json");
  state.rulesets = [
    {
      id: 28216368,
      name: "block-large-files",
      target: "push",
      source_type: "Repository",
      enforcement: "active",
      bypass_actors: [],
      conditions: {
        repository_name: { include: ["~ALL"], exclude: [] },
      },
      rules: [{ type: "max_file_size", parameters: { max_file_size: 5 } }],
    },
  ];
  const { seam } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("create");

  const missingTarget = loadFixture("settings-drift.json");
  missingTarget.rulesets = [
    {
      id: 28216369,
      name: "missing-target",
      source_type: "Repository",
      enforcement: "active",
      bypass_actors: [],
      conditions: {},
      rules: [],
    },
  ];
  const refused = await planRepositorySettings(
    ROOT,
    createFixtureSeam(missingTarget),
    throwawaySlug,
  );
  expect(refused.ok).toBe(false);
  if (refused.ok) return;
  expect(refused.kind).toBe("unreadable-field");
  expect(refused.message).toContain("rulesets.28216369.target");
});
