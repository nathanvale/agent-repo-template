import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import type { SettingsSeam } from "../../../src/repository-settings/github-seam.ts";
import { planRepositorySettings } from "../../../src/repository-settings/settings-apply.ts";
import {
  isPlainRecord,
  SETTINGS_DEFINITION_FILE,
} from "../../../src/repository-settings/settings-definition.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  githubDefault,
  labelSlug as slug,
  matchingState,
  seeded,
  seededLabel,
} from "../../support/label-fixtures.ts";
import { applyRepositorySettings } from "../../support/shipped-repo-settings.ts";

const folder = ownedFolders();

function trackingSeam(state: FixtureState): {
  readonly seam: SettingsSeam;
  readonly writes: string[];
} {
  const inner = createFixtureSeam(state);
  const writes: string[] = [];
  return {
    writes,
    seam: {
      request: async (method, endpoint, payload) => {
        if (method !== "GET") writes.push(`${method} ${endpoint}`);
        return await inner.request(method, endpoint, payload);
      },
    },
  };
}

function settingsRoot(labels: unknown): string {
  const dir = folder("repo-settings-labels-");
  const raw: unknown = JSON.parse(
    readFileSync(join(ROOT, SETTINGS_DEFINITION_FILE), "utf8"),
  );
  if (!isPlainRecord(raw))
    throw new Error(
      "repository-settings.json is not a JSON object. Repair: restore it from git.",
    );
  writeFileSync(
    join(dir, SETTINGS_DEFINITION_FILE),
    `${JSON.stringify({ ...raw, labels }, null, 2)}\n`,
  );
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  cpSync(
    join(ROOT, ".github", "workflows", "ci.yml"),
    join(dir, ".github", "workflows", "ci.yml"),
  );
  return dir;
}

const base = "/repos/nathanvale/agent-content-studio/labels";

test("plan lists one create per missing seeded label, keeps GitHub's own labels, and writes nothing", async () => {
  const { seam, writes } = trackingSeam(matchingState([githubDefault]));
  const planned = await planRepositorySettings(ROOT, seam, slug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.differences).toEqual(
    seeded.map((label) => ({
      area: "labels",
      field: `labels.${label.name}`,
      current: null,
      wanted: label,
    })),
  );
  expect(planned.plan.unmanagedLabels).toEqual(["documentation"]);
  expect(writes).toEqual([]);
});

test("a repository whose triage labels were made by hand plans only their colour and description drift", async () => {
  const handMade = seeded.map((label) =>
    label.name === "needs-triage"
      ? { ...label, color: "FBCA04", description: null }
      : label.name === "wontfix"
        ? { ...label, color: "000000" }
        : label,
  );
  const planned = await planRepositorySettings(
    ROOT,
    createFixtureSeam(matchingState(handMade)),
    slug,
  );
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.differences).toEqual([
    {
      area: "labels",
      field: "labels.needs-triage",
      current: { name: "needs-triage", color: "fbca04", description: "" },
      wanted: seededLabel("needs-triage"),
    },
    {
      area: "labels",
      field: "labels.wontfix",
      current: {
        name: "wontfix",
        color: "000000",
        description: "Closed without action",
      },
      wanted: seededLabel("wontfix"),
    },
  ]);
});

test("apply creates missing labels, corrects drift and a name's case, keeps unmanaged labels, and a second plan and apply find nothing", async () => {
  const state = matchingState([
    githubDefault,
    {
      name: "Needs-Info",
      color: "d876e3",
      description: "Waiting on the reporter for more information",
    },
  ]);
  const { seam, writes } = trackingSeam(state);
  const applied = await applyRepositorySettings(ROOT, seam, slug);
  expect(applied.ok).toBe(true);
  if (!applied.ok) return;
  expect(applied.applied).toBe(12);
  expect(writes.filter((write) => write.includes("/labels"))).toEqual([
    `POST ${base}`,
    `PATCH ${base}/Needs-Info`,
    ...Array.from({ length: 10 }, () => `POST ${base}`),
  ]);
  expect(state.labels).toEqual([
    githubDefault,
    seededLabel("needs-info"),
    ...seeded.filter((label) => label.name !== "needs-info"),
  ]);

  const writesAfterApply = writes.length;
  const replanned = await planRepositorySettings(ROOT, seam, slug);
  expect(replanned.ok).toBe(true);
  if (!replanned.ok) return;
  expect(replanned.plan.differences).toEqual([]);
  expect(replanned.plan.unmanagedLabels).toEqual(["documentation"]);
  const reapplied = await applyRepositorySettings(ROOT, seam, slug);
  expect(reapplied.ok && reapplied.applied).toBe(0);
  expect(writes.length).toBe(writesAfterApply);
});

test("only --allow-remove-unmanaged-labels plans and applies removing a label the definition does not declare", async () => {
  const state = matchingState([...seeded, githubDefault]);
  const { seam, writes } = trackingSeam(state);

  const keep = await applyRepositorySettings(ROOT, seam, slug);
  expect(keep.ok && keep.applied).toBe(0);
  expect(writes).toEqual([]);

  const planned = await planRepositorySettings(ROOT, seam, slug, {
    removeUnmanagedLabels: true,
  });
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.differences).toEqual([
    {
      area: "labels",
      field: "labels.documentation",
      current: githubDefault,
      wanted: null,
    },
  ]);
  expect(planned.plan.unmanagedLabels).toEqual([]);

  const removed = await applyRepositorySettings(ROOT, seam, slug, undefined, {
    allowRemoveUnmanagedLabels: true,
  });
  expect(removed.ok && removed.applied).toBe(1);
  expect(writes).toEqual([`DELETE ${base}/documentation`]);
  expect(state.labels).toEqual([...seeded]);
});

test.each([
  [
    "labels is not an array",
    { name: "bug" },
    "repository-settings.json: labels must be an array. Repair: write labels as an array of label objects in repository-settings.json.",
  ],
  [
    "an entry is not an object",
    ["bug"],
    'repository-settings.json: labels[0] must be a JSON object. Repair: write labels[0] as { "name", "color", "description" } in repository-settings.json.',
  ],
  [
    "a name is blank",
    [{ name: "  ", color: "ffffff", description: "" }],
    "repository-settings.json: labels[0].name must be a non-empty string of at most 50 characters. Repair: set labels[0].name in repository-settings.json.",
  ],
  [
    "a name is longer than GitHub allows",
    [{ name: "n".repeat(51), color: "ffffff", description: "" }],
    "repository-settings.json: labels[0].name must be a non-empty string of at most 50 characters. Repair: set labels[0].name in repository-settings.json.",
  ],
  [
    "a colour keeps its #",
    [{ name: "bug", color: "#d73a4a", description: "" }],
    'repository-settings.json: labels[0].color must be six hexadecimal digits without "#". Repair: set labels[0].color, for example "0e8a16" in repository-settings.json.',
  ],
  [
    "a description is longer than GitHub allows",
    [{ name: "bug", color: "d73a4a", description: "d".repeat(101) }],
    "repository-settings.json: labels[0].description must be a string of at most 100 characters. Repair: set labels[0].description in repository-settings.json.",
  ],
  [
    "two names differ only in case",
    [
      { name: "bug", color: "d73a4a", description: "" },
      { name: "Bug", color: "d73a4a", description: "" },
    ],
    'repository-settings.json: labels names "bug" and "Bug" twice, and GitHub matches label names without case. Repair: keep one of "bug" and "Bug" in repository-settings.json.',
  ],
])(
  "plan refuses a definition where %s, before reading GitHub",
  async (_case, labels, message) => {
    const { seam, writes } = trackingSeam(matchingState(seeded));
    let reads = 0;
    const counting: SettingsSeam = {
      request: async (method, endpoint, payload) => {
        reads += 1;
        return await seam.request(method, endpoint, payload);
      },
    };
    const planned = await planRepositorySettings(
      settingsRoot(labels),
      counting,
      slug,
    );
    expect(planned).toMatchObject({
      ok: false,
      kind: "invalid-definition",
      message,
    });
    expect(reads).toBe(0);
    expect(writes).toEqual([]);
  },
);

test("plan refuses when GitHub will not list the labels, naming the endpoint and status", async () => {
  const state = matchingState(seeded);
  state.endpoint_errors = {
    "/labels": { status: 403, message: "Resource not accessible" },
  };
  const planned = await planRepositorySettings(
    ROOT,
    createFixtureSeam(state),
    slug,
  );
  expect(planned).toEqual({
    ok: false,
    kind: "unreadable-field",
    message: `Cannot read labels from GET ${base}?per_page=100&page=1 on nathanvale/agent-content-studio (HTTP 403): Resource not accessible.`,
    repair:
      "sign in as an account with Issues read on nathanvale/agent-content-studio, then rerun bun run repo-settings.",
  });
});

test.each([
  ["a name", { color: "d73a4a", description: null }],
  ["a string color", { name: "bug", color: 7, description: null }],
  [
    "a hexadecimal color",
    { name: "bug", color: "not-a-color", description: null },
  ],
  [
    "a string or null description",
    { name: "bug", color: "d73a4a", description: 5 },
  ],
])(
  "plan refuses a live label without %s rather than planning a write for it",
  async (_case, live) => {
    const inner = createFixtureSeam(matchingState(seeded));
    const seam: SettingsSeam = {
      request: async (method, endpoint, payload) =>
        endpoint.includes("/labels?")
          ? { status: 200, body: [live] }
          : await inner.request(method, endpoint, payload),
    };
    const planned = await planRepositorySettings(ROOT, seam, slug);
    expect(planned).toMatchObject({
      ok: false,
      kind: "unreadable-field",
      message: `GET ${base}?per_page=100&page=1 on nathanvale/agent-content-studio returned a label without a string name, six-digit hexadecimal color, and string or null description.`,
    });
  },
);

test("plan refuses a failed label list even when its body is a list", async () => {
  const inner = createFixtureSeam(matchingState(seeded));
  const seam: SettingsSeam = {
    request: async (method, endpoint, payload) =>
      endpoint.includes("/labels?")
        ? { status: 500, body: [], message: "Server Error" }
        : await inner.request(method, endpoint, payload),
  };
  const planned = await planRepositorySettings(ROOT, seam, slug);
  expect(planned).toMatchObject({
    ok: false,
    kind: "unreadable-field",
    message: `Cannot read labels from GET ${base}?per_page=100&page=1 on nathanvale/agent-content-studio (HTTP 500): Server Error.`,
  });
});

test("apply with --allow-remove-unmanaged-labels reads back the removal and refuses when the label is still there", async () => {
  const state = matchingState([...seeded, githubDefault]);
  state.ignore_writes = true;
  const removed = await applyRepositorySettings(
    ROOT,
    createFixtureSeam(state),
    slug,
    undefined,
    { allowRemoveUnmanagedLabels: true },
  );
  expect(removed).toMatchObject({
    ok: false,
    kind: "readback-mismatch",
    remaining: [
      {
        area: "labels",
        field: "labels.documentation",
        current: githubDefault,
        wanted: null,
      },
    ],
  });
});

test("plan reads every page of labels and refuses past ten full pages", async () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      name: `extra-${String(index)}`,
      color: "ededed",
      description: null,
    }));
  const tenPages = await planRepositorySettings(
    ROOT,
    createFixtureSeam(matchingState([...seeded, ...many(988)])),
    slug,
  );
  expect(tenPages.ok).toBe(true);
  if (!tenPages.ok) return;
  expect(tenPages.plan.differences).toEqual([]);
  expect(tenPages.plan.unmanagedLabels).toHaveLength(988);

  const tooMany = await planRepositorySettings(
    ROOT,
    createFixtureSeam(matchingState([...seeded, ...many(989)])),
    slug,
  );
  expect(tooMany).toMatchObject({
    ok: false,
    kind: "plan-limit",
    message:
      "nathanvale/agent-content-studio has more than 1000 labels; repo-settings reads at most 10 pages of 100.",
  });
});
