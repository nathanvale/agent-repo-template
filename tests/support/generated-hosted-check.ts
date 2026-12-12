import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOSTED_CHECK_FOLDER, KERNEL_RECIPE } from "../../src/shared/recipe.ts";
import { readBunPin } from "../../src/toolchain/toolchain.ts";

const WORKFLOW_FILE = `${HOSTED_CHECK_FOLDER}/ci.yml`;
const WORKFLOW_PATTERN = `${HOSTED_CHECK_FOLDER}/*.{yml,yaml}`;
const CHECKOUT_ACTION = "actions/checkout";
const MISE_ACTION = "jdx/mise-action";
const REQUIRED_ACTIONS = [CHECKOUT_ACTION, MISE_ACTION] as const;

export type PlainObject = Record<string, unknown>;

type TemplatePins = {
  readonly bunVersion: string | undefined;
  readonly miseVersion: string | undefined;
  readonly actions: ReadonlyMap<string, string>;
  readonly problems: readonly string[];
};

export function asRecord(value: unknown): PlainObject | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.fromEntries(Object.entries(value));
}

export function own(record: PlainObject, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function scalar(value: unknown): string | undefined {
  return typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? String(value)
    : undefined;
}

function parseActionPin(
  uses: string,
): [action: string, ref: string] | undefined {
  const match = /^([^@/\s]+\/[^@\s]+)@([^\s]+)$/.exec(uses);
  const action = match?.[1];
  const ref = match?.[2];
  return action !== undefined && ref !== undefined ? [action, ref] : undefined;
}

function parseYamlFile(
  path: string,
  label: string,
): {
  readonly document?: PlainObject;
  readonly raw?: string;
  readonly error?: string;
} {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    return {
      error: `${label} cannot be read: ${error instanceof Error ? error.message : String(error)}. Repair: restore ${label} as a readable UTF-8 YAML file.`,
    };
  }
  try {
    const parsed = asRecord(Bun.YAML.parse(raw));
    if (parsed === undefined)
      return {
        error: `${label} is not a YAML mapping. Repair: write a valid GitHub Actions workflow mapping in ${label}.`,
      };
    return { document: parsed, raw };
  } catch (error) {
    return {
      error: `${label} is not valid YAML: ${error instanceof Error ? error.message : String(error)}. Repair: fix the YAML syntax in ${label}.`,
    };
  }
}

function workflowSteps(document: PlainObject): PlainObject[] {
  const jobs = asRecord(own(document, "jobs"));
  if (jobs === undefined) return [];
  const steps: PlainObject[] = [];
  for (const job of Object.values(jobs)) {
    const body = asRecord(job);
    const list = body === undefined ? undefined : own(body, "steps");
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const record = asRecord(item);
      if (record !== undefined) steps.push(record);
    }
  }
  return steps;
}

function bunPinOf(root: string): string | undefined {
  const path = join(root, "package.json");
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return undefined;
  return readBunPin(JSON.parse(readFileSync(path, "utf8")));
}

async function readTemplatePins(template: string): Promise<TemplatePins> {
  const problems: string[] = [];
  const bunVersion = bunPinOf(template);
  if (bunVersion === undefined)
    problems.push(
      'template package.json has no toolchain pin. Repair: add "devEngines": { "packageManager": { "name": "bun", "version": "<version>", "onFail": "error" } } to package.json.',
    );
  const files = (
    await Array.fromAsync(
      new Bun.Glob(WORKFLOW_PATTERN).scan({ cwd: template, dot: true }),
    )
  ).toSorted();
  if (files.length === 0)
    return {
      bunVersion,
      miseVersion: undefined,
      actions: new Map(),
      problems: [
        ...problems,
        `template has no workflow under ${HOSTED_CHECK_FOLDER}/. Repair: add the template's hosted check workflow before comparing generated pins.`,
      ],
    };
  const refsByAction = new Map<string, Set<string>>();
  const miseVersions = new Set<string>();
  for (const file of files) {
    const loaded = parseYamlFile(join(template, file), `template ${file}`);
    if (loaded.error !== undefined || loaded.document === undefined) {
      problems.push(loaded.error ?? `template ${file} could not be parsed.`);
      continue;
    }
    for (const step of workflowSteps(loaded.document)) {
      const uses = scalar(own(step, "uses"));
      if (uses === undefined || uses.startsWith("./")) continue;
      const parsed = parseActionPin(uses);
      if (parsed === undefined) {
        problems.push(
          `template ${file} uses ${uses} without an action pin. Repair: pin it as owner/repo@ref.`,
        );
        continue;
      }
      const [action, ref] = parsed;
      const seen = refsByAction.get(action) ?? new Set<string>();
      seen.add(ref);
      refsByAction.set(action, seen);
      if (action === MISE_ACTION) {
        const inputs = asRecord(own(step, "with"));
        const version =
          inputs === undefined ? undefined : scalar(own(inputs, "version"));
        if (version !== undefined) miseVersions.add(version);
      }
    }
  }
  const actions = new Map<string, string>();
  for (const [action, refs] of refsByAction) {
    const sorted = [...refs].toSorted();
    if (sorted.length === 1 && sorted[0] !== undefined)
      actions.set(action, `${action}@${sorted[0]}`);
    else
      problems.push(
        `template workflows pin ${action} to multiple refs (${sorted.join(", ")}). Repair: use one pin for ${action} across ${HOSTED_CHECK_FOLDER}/.`,
      );
  }
  for (const required of REQUIRED_ACTIONS)
    if (!actions.has(required) && !refsByAction.has(required))
      problems.push(
        `template workflows do not pin ${required}. Repair: pin ${required} in ${HOSTED_CHECK_FOLDER}/.`,
      );
  const miseVersion =
    miseVersions.size === 1 ? [...miseVersions][0] : undefined;
  if (miseVersions.size > 1)
    problems.push(
      `template workflows pin mise-action version ${[...miseVersions].toSorted().join(", ")}. Repair: align mise-action version across ${HOSTED_CHECK_FOLDER}/.`,
    );
  return { bunVersion, miseVersion, actions, problems };
}

const PULL_REQUEST_TYPES = [
  "opened",
  "synchronize",
  "reopened",
  "edited",
] as const;

const SORTED_PULL_REQUEST_TYPES = [...PULL_REQUEST_TYPES].toSorted();

function pullRequestTriggerProblem(
  on: PlainObject,
  where: string,
): string | undefined {
  if (!Object.hasOwn(on, "pull_request")) return undefined;
  const pr = asRecord(own(on, "pull_request"));
  const keys = pr === undefined ? [] : Object.keys(pr).toSorted();
  const types = pr === undefined ? undefined : own(pr, "types");
  const hasRequiredTypes =
    Array.isArray(types) &&
    types.every((item): item is string => typeof item === "string") &&
    Bun.deepEquals(types.toSorted(), SORTED_PULL_REQUEST_TYPES);
  if (pr === undefined || !Bun.deepEquals(keys, ["types"]) || !hasRequiredTypes)
    return `${where} pull_request trigger must set types: [${PULL_REQUEST_TYPES.join(", ")}] with no path filter. Repair: set pull_request.types to [${PULL_REQUEST_TYPES.join(", ")}] with no paths or paths-ignore.`;
  return undefined;
}

function triggerProblems(document: PlainObject, where: string): string[] {
  const problems: string[] = [];
  const on = asRecord(own(document, "on"));
  if (on === undefined)
    return [
      `${where} has no on trigger mapping. Repair: trigger on pull_request and push to main.`,
    ];
  const events = Object.keys(on).toSorted();
  if (
    !Bun.deepEquals(events, [
      "pull_request",
      "push",
      "schedule",
      "workflow_dispatch",
    ])
  )
    problems.push(
      `${where} triggers on ${events.join(", ") || "nothing"}, not pull_request, push, schedule and workflow_dispatch. Repair: trigger on pull_request, push to branches: [main], the nightly schedule and workflow_dispatch.`,
    );
  const prProblem = pullRequestTriggerProblem(on, where);
  if (prProblem !== undefined) problems.push(prProblem);
  if (Object.hasOwn(on, "push")) {
    const push = asRecord(own(on, "push"));
    const keys = push === undefined ? [] : Object.keys(push).toSorted();
    const branches = push === undefined ? undefined : own(push, "branches");
    if (
      push === undefined ||
      !Bun.deepEquals(keys, ["branches"]) ||
      !Bun.deepEquals(branches, ["main"])
    )
      problems.push(
        `${where} push trigger must target branches: [main] with no path filter. Repair: set push.branches to [main] with no paths or paths-ignore.`,
      );
  }
  return problems;
}

function permissionProblems(document: PlainObject, where: string): string[] {
  const permissions = asRecord(own(document, "permissions"));
  if (
    permissions === undefined ||
    !Bun.deepEquals(permissions, { contents: "read" })
  )
    return [
      `${where} must set read-only permissions (contents: read). Repair: set top-level permissions to contents: read.`,
    ];
  return [];
}

const CONCURRENCY_GROUP =
  "${{ github.workflow }}-${{ github.head_ref || github.run_id }}";
const NIGHTLY_OPT_IN_CONDITION =
  "github.event_name != 'schedule' || vars.ENABLE_NIGHTLY == 'true'";

function concurrencyProblems(document: PlainObject, where: string): string[] {
  const concurrency = asRecord(own(document, "concurrency"));
  if (
    concurrency === undefined ||
    scalar(own(concurrency, "group")) !== CONCURRENCY_GROUP ||
    own(concurrency, "cancel-in-progress") !== true
  )
    return [
      `${where} must cancel stale pull request runs without cancelling pushes to the default branch. Repair: set top-level concurrency with group: ${CONCURRENCY_GROUP} and cancel-in-progress: true.`,
    ];
  return [];
}

const D15_CHECK = "the D15 mise lock failure report";
const GROWTH_CHECK = "the Fallow recorded-hits growth check";
const TEST_COUNTS_CHECK = "the dropped-tests check against main's reports";
const TEST_COUNTS_BASE = "${{ github.event.pull_request.base.sha }}";
const JOB_PERMISSIONS = { actions: "read", contents: "read" };
const GROWTH_BASE =
  "${{ github.event.pull_request.base.sha || github.event.before }}";
const GROWTH_EVENT_NAME = "${{ github.event_name }}";
const STATIC_CHECKS = "bun run check:static";
const ADVISORY_AUDIT = "bun audit --audit-level=high";
const TURBO_TASKS =
  'bunx turbo run build test "$TURBO_FLAG" --output-logs=errors-only';
const CACHE_RESTORE = "actions/cache/restore";
const CACHE_SAVE = "actions/cache/save";
const UPLOAD_ARTIFACT = "actions/upload-artifact";
const SAVE_FROM_MAIN =
  "github.ref == 'refs/heads/main' && github.event_name != 'pull_request'";

function field(step: PlainObject, block: string, key: string) {
  const record = asRecord(own(step, block));
  return record === undefined ? undefined : scalar(own(record, key));
}

function stepSummary(step: PlainObject) {
  const run = scalar(own(step, "run"));
  return {
    uses: scalar(own(step, "uses"))?.split("@")[0],
    if: scalar(own(step, "if")),
    run: run?.includes("bun run check:branch")
      ? GROWTH_CHECK
      : run?.includes("bun run check:test-counts")
        ? TEST_COUNTS_CHECK
        : run?.includes("D15:")
          ? D15_CHECK
          : run,
    fetchDepth: field(step, "with", "fetch-depth"),
    base: field(step, "env", "BASE"),
    eventName: field(step, "env", "EVENT_NAME"),
  };
}

function miseActionProblems(
  step: PlainObject,
  stepLabel: string,
  expectedVersion: string,
): string[] {
  const problems: string[] = [];
  const inputs = asRecord(own(step, "with"));
  const version =
    inputs === undefined ? undefined : scalar(own(inputs, "version"));
  if (inputs !== undefined && Object.hasOwn(inputs, "bun-version"))
    problems.push(
      `${stepLabel} sets bun-version. Repair: remove bun-version and pin mise version: "${expectedVersion}" in generated-repository/hosted-check/ci.yml.`,
    );
  else if (version === undefined)
    problems.push(
      `${stepLabel} has no mise version. Repair: set version: "${expectedVersion}" in generated-repository/hosted-check/ci.yml.`,
    );
  else if (version !== expectedVersion)
    problems.push(
      `${stepLabel} sets mise version ${version}, and the template pins ${expectedVersion}. Repair: set version: "${expectedVersion}" in generated-repository/hosted-check/ci.yml.`,
    );
  if (inputs === undefined || own(inputs, "cache") !== false)
    problems.push(
      `${stepLabel} must set cache: false. Repair: set cache: false on jdx/mise-action in generated-repository/hosted-check/ci.yml.`,
    );
  return problems;
}

function pinStepProblems(
  steps: readonly PlainObject[],
  pins: TemplatePins,
  where: string,
): string[] {
  const problems: string[] = [];
  for (const [index, step] of steps.entries()) {
    const uses = scalar(own(step, "uses"));
    if (uses === undefined) continue;
    const stepLabel = `${where} job check step #${index + 1}`;
    const parsed = parseActionPin(uses);
    if (parsed === undefined) {
      problems.push(
        `${stepLabel} uses ${uses} without an action pin. Repair: pin it exactly as the template pins its own actions.`,
      );
      continue;
    }
    const [action] = parsed;
    const expected = pins.actions.get(action);
    if (expected === undefined)
      problems.push(
        `${stepLabel} uses ${uses}, which the template's workflows do not pin. Repair: use only actions pinned in the template's ${HOSTED_CHECK_FOLDER}/.`,
      );
    else if (uses !== expected)
      problems.push(
        `${stepLabel} uses ${uses}, and the template pins ${expected}. Repair: set uses: ${expected} in generated-repository/hosted-check/ci.yml.`,
      );
    if (action === MISE_ACTION && pins.miseVersion !== undefined)
      problems.push(...miseActionProblems(step, stepLabel, pins.miseVersion));
  }
  return problems;
}

function jobGuardProblems(check: PlainObject, where: string): string[] {
  const problems: string[] = [];
  if (scalar(own(check, "if")) !== NIGHTLY_OPT_IN_CONDITION)
    problems.push(
      `${where} job check must keep scheduled nightly runs off unless opted in. Repair: set if: ${NIGHTLY_OPT_IN_CONDITION} on jobs.check.`,
    );
  const timeoutMinutes = own(check, "timeout-minutes");
  if (
    typeof timeoutMinutes !== "number" ||
    !Number.isInteger(timeoutMinutes) ||
    timeoutMinutes <= 0
  )
    problems.push(
      `${where} job check has no positive timeout-minutes bound. Repair: set timeout-minutes to a positive integer on jobs.check.`,
    );
  return problems;
}

const NO_STEP_FIELDS = {
  uses: undefined,
  if: undefined,
  run: undefined,
  fetchDepth: undefined,
  base: undefined,
  eventName: undefined,
};

const EXPECTED_STEP_SUMMARY = [
  { ...NO_STEP_FIELDS, uses: CHECKOUT_ACTION, fetchDepth: "0" },
  { ...NO_STEP_FIELDS, uses: MISE_ACTION },
  {
    ...NO_STEP_FIELDS,
    if: "failure() && steps.mise-install.outcome == 'failure'",
    run: D15_CHECK,
  },
  { ...NO_STEP_FIELDS, uses: CACHE_RESTORE },
  { ...NO_STEP_FIELDS, run: "bun install --frozen-lockfile" },
  { ...NO_STEP_FIELDS, run: ADVISORY_AUDIT },
  { ...NO_STEP_FIELDS, run: STATIC_CHECKS },
  { ...NO_STEP_FIELDS, run: TURBO_TASKS },
  { ...NO_STEP_FIELDS, uses: UPLOAD_ARTIFACT, if: "always()" },
  {
    ...NO_STEP_FIELDS,
    if: "github.event_name == 'pull_request'",
    run: TEST_COUNTS_CHECK,
    base: TEST_COUNTS_BASE,
  },
  {
    ...NO_STEP_FIELDS,
    if: "github.event_name != 'schedule'",
    run: GROWTH_CHECK,
    base: GROWTH_BASE,
    eventName: GROWTH_EVENT_NAME,
  },
  { ...NO_STEP_FIELDS, uses: CACHE_SAVE, if: SAVE_FROM_MAIN },
];

function jobProblems(
  document: PlainObject,
  pins: TemplatePins,
  where: string,
): string[] {
  const jobs = asRecord(own(document, "jobs"));
  if (jobs === undefined || !Bun.deepEquals(Object.keys(jobs), ["check"]))
    return [
      `${where} must define only the check job. Repair: define jobs.check in generated-repository/hosted-check/ci.yml.`,
    ];
  const check = asRecord(own(jobs, "check"));
  if (check === undefined)
    return [
      `${where} job check is not a mapping. Repair: define jobs.check with runs-on and steps.`,
    ];
  const problems = jobGuardProblems(check, where);
  if (scalar(own(check, "runs-on")) !== "ubuntu-latest")
    problems.push(
      `${where} job check runs on ${String(own(check, "runs-on"))}, not ubuntu-latest. Repair: set runs-on: ubuntu-latest.`,
    );
  if (!Bun.deepEquals(asRecord(own(check, "permissions")), JOB_PERMISSIONS))
    problems.push(
      `${where} job check must read only contents and Actions runs (actions: read, contents: read), so its dropped-tests step can download main's test reports. Repair: set permissions on jobs.check to actions: read and contents: read, and keep top-level permissions at contents: read.`,
    );
  const rawSteps = own(check, "steps");
  if (!Array.isArray(rawSteps))
    return [
      ...problems,
      `${where} job check has no steps list. Repair: add checkout, jdx/mise-action@v5, bun install --frozen-lockfile and ${KERNEL_RECIPE.checkCommand}.`,
    ];
  const steps = rawSteps.map(asRecord);
  if (steps.some((step) => step === undefined))
    return [
      ...problems,
      `${where} job check has a non-mapping step. Repair: write each step as a mapping.`,
    ];
  const validSteps = steps.filter(
    (step): step is PlainObject => step !== undefined,
  );
  problems.push(...pinStepProblems(validSteps, pins, where));
  const checkoutPin = pins.actions.get(CHECKOUT_ACTION);
  const misePin = pins.actions.get(MISE_ACTION);
  if (!Bun.deepEquals(validSteps.map(stepSummary), EXPECTED_STEP_SUMMARY))
    problems.push(
      `${where} job check must run ${checkoutPin ?? CHECKOUT_ACTION} with fetch-depth: 0, ${misePin ?? MISE_ACTION}, the D15 failure step, bun install --frozen-lockfile, ${ADVISORY_AUDIT}, ${STATIC_CHECKS}, Turborepo build and test (${TURBO_TASKS}), upload the JUnit report (${UPLOAD_ARTIFACT} with if: always()), the dropped-tests check (bun run check:test-counts) on pull requests with BASE ${TEST_COUNTS_BASE}, the branch checks (bun run check:branch) with BASE ${GROWTH_BASE} and EVENT_NAME ${GROWTH_EVENT_NAME}, and the cache restore and save from main only (${CACHE_RESTORE}, ${CACHE_SAVE}). Repair: match those steps in order in generated-repository/hosted-check/ci.yml.`,
    );
  return problems;
}

export async function generatedHostedCheckProblems(
  template: string,
  generated: string,
  name: string,
): Promise<string[]> {
  const pins = await readTemplatePins(template);
  if (pins.problems.length > 0) return [...pins.problems];
  const where = `${name} ${WORKFLOW_FILE}`;
  const path = join(generated, WORKFLOW_FILE);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
    return [
      `${name} has no ${WORKFLOW_FILE}. Repair: copy generated-repository/hosted-check into ${HOSTED_CHECK_FOLDER} in KERNEL_RECIPE in src/shared/recipe.ts.`,
    ];
  const loaded = parseYamlFile(path, where);
  if (
    loaded.error !== undefined ||
    loaded.document === undefined ||
    loaded.raw === undefined
  )
    return [loaded.error ?? `${where} could not be parsed.`];
  const problems: string[] = [];
  if (scalar(own(loaded.document, "name")) !== "Hosted check")
    problems.push(
      `${where} is named ${String(own(loaded.document, "name"))}, not Hosted check. Repair: set name: Hosted check in generated-repository/hosted-check/ci.yml.`,
    );
  if (/\bsecrets\./.test(loaded.raw))
    problems.push(
      `${where} references GitHub secrets. Repair: keep secrets out of generated-repository/hosted-check/ci.yml.`,
    );
  problems.push(...triggerProblems(loaded.document, where));
  problems.push(...permissionProblems(loaded.document, where));
  problems.push(...concurrencyProblems(loaded.document, where));
  problems.push(...jobProblems(loaded.document, pins, where));
  return problems;
}
