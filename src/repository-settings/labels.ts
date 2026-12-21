import type { RepositoryTarget, SettingsSeam } from "./github-seam.ts";
import {
  compareText,
  definitionError,
  isPlainRecord,
  ownField,
} from "./ruleset-record.ts";
import {
  refusal,
  repoBase,
  repoLabel,
  type SettingsRefusal,
} from "./settings-refusal.ts";

export type LabelDefinition = {
  readonly name: string;
  readonly color: string;
  readonly description: string;
};

export type LabelChange =
  | { readonly kind: "create"; readonly wanted: LabelDefinition }
  | {
      readonly kind: "update";
      readonly liveName: string;
      readonly live: LabelDefinition;
      readonly wanted: LabelDefinition;
    }
  | {
      readonly kind: "remove";
      readonly liveName: string;
      readonly live: LabelDefinition;
    };

export type LabelPlan = {
  readonly changes: readonly LabelChange[];
  readonly unmanaged: readonly string[];
};

const githubMaxNameLength = 50;
const githubMaxDescriptionLength = 100;
const labelsPerPage = 100;
const maxLabelPages = 10;
const colorPattern = /^[0-9a-f]{6}$/i;

export function isLabelColor(value: unknown): value is string {
  return typeof value === "string" && colorPattern.test(value);
}

const labelKey = (name: string): string => name.toLowerCase();

function parseLabel(entry: unknown, label: string): LabelDefinition {
  if (!isPlainRecord(entry))
    throw definitionError(
      `${label} must be a JSON object`,
      `write ${label} as { "name", "color", "description" }`,
    );
  const name = ownField(entry, "name");
  if (
    typeof name !== "string" ||
    name.trim() === "" ||
    name.length > githubMaxNameLength
  )
    throw definitionError(
      `${label}.name must be a non-empty string of at most ${String(githubMaxNameLength)} characters`,
      `set ${label}.name`,
    );
  const color = ownField(entry, "color");
  if (!isLabelColor(color))
    throw definitionError(
      `${label}.color must be six hexadecimal digits without "#"`,
      `set ${label}.color, for example "0e8a16"`,
    );
  const description = ownField(entry, "description");
  if (
    typeof description !== "string" ||
    description.length > githubMaxDescriptionLength
  )
    throw definitionError(
      `${label}.description must be a string of at most ${String(githubMaxDescriptionLength)} characters`,
      `set ${label}.description`,
    );
  return { name, color: color.toLowerCase(), description };
}

export function parseLabelDefinitions(
  value: unknown,
): readonly LabelDefinition[] {
  if (!Array.isArray(value))
    throw definitionError(
      "labels must be an array",
      "write labels as an array of label objects",
    );
  const labels = Array.from<unknown>(value).map((entry, index) =>
    parseLabel(entry, `labels[${String(index)}]`),
  );
  const seen = new Map<string, string>();
  for (const label of labels) {
    const earlier = seen.get(labelKey(label.name));
    if (earlier !== undefined)
      throw definitionError(
        `labels names ${JSON.stringify(earlier)} and ${JSON.stringify(label.name)} twice, and GitHub matches label names without case`,
        `keep one of ${JSON.stringify(earlier)} and ${JSON.stringify(label.name)}`,
      );
    seen.set(labelKey(label.name), label.name);
  }
  return labels;
}

function readLiveLabel(entry: unknown): LabelDefinition | undefined {
  const name = ownField(entry, "name");
  const color = ownField(entry, "color");
  const description = ownField(entry, "description");
  if (typeof name !== "string" || !isLabelColor(color)) return undefined;
  if (description !== null && typeof description !== "string") return undefined;
  return { name, color: color.toLowerCase(), description: description ?? "" };
}

export type LabelRead =
  | { readonly ok: true; readonly labels: readonly LabelDefinition[] }
  | SettingsRefusal;

async function readLabelPage(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  page: number,
): Promise<LabelRead> {
  const endpoint = `${repoBase(slug)}/labels?per_page=${String(labelsPerPage)}&page=${String(page)}`;
  const response = await seam.request("GET", endpoint);
  if (response.status !== 200 || !Array.isArray(response.body))
    return refusal(
      "unreadable-field",
      `Cannot read labels from GET ${endpoint} on ${repoLabel(slug)} (HTTP ${String(response.status)}): ${response.message ?? "the reply is not a list of labels"}.`,
      `sign in as an account with Issues read on ${repoLabel(slug)}, then rerun bun run repo-settings.`,
    );
  const labels: LabelDefinition[] = [];
  for (const entry of Array.from<unknown>(response.body)) {
    const live = readLiveLabel(entry);
    if (live === undefined)
      return refusal(
        "unreadable-field",
        `GET ${endpoint} on ${repoLabel(slug)} returned a label without a string name, six-digit hexadecimal color, and string or null description.`,
        `check what GitHub returns for ${repoLabel(slug)}'s labels, then rerun bun run repo-settings.`,
      );
    labels.push(live);
  }
  return { ok: true, labels };
}

export async function readLiveLabels(
  seam: SettingsSeam,
  slug: RepositoryTarget,
): Promise<LabelRead> {
  const labels: LabelDefinition[] = [];
  const pageThatProvesMore = maxLabelPages + 1;
  for (let page = 1; page <= pageThatProvesMore; page += 1) {
    const read = await readLabelPage(seam, slug, page);
    if (!read.ok) return read;
    if (page > maxLabelPages && read.labels.length > 0) break;
    labels.push(...read.labels);
    if (read.labels.length < labelsPerPage) return { ok: true, labels };
  }
  return refusal(
    "plan-limit",
    `${repoLabel(slug)} has more than ${String(maxLabelPages * labelsPerPage)} labels; repo-settings reads at most ${String(maxLabelPages)} pages of ${String(labelsPerPage)}.`,
    `delete unused labels on ${repoLabel(slug)} until it has ${String(maxLabelPages * labelsPerPage)} or fewer, then rerun bun run repo-settings.`,
  );
}

export function compareLabels(
  live: readonly LabelDefinition[],
  wanted: readonly LabelDefinition[],
  removeUnmanaged: boolean,
): LabelPlan {
  const liveByKey = new Map(live.map((label) => [labelKey(label.name), label]));
  const wantedKeys = new Set(wanted.map((label) => labelKey(label.name)));
  const changes: LabelChange[] = [];
  for (const label of wanted) {
    const current = liveByKey.get(labelKey(label.name));
    if (current === undefined) changes.push({ kind: "create", wanted: label });
    else if (
      current.name !== label.name ||
      current.color !== label.color ||
      current.description !== label.description
    )
      changes.push({
        kind: "update",
        liveName: current.name,
        live: current,
        wanted: label,
      });
  }
  const unmanaged = live
    .filter((label) => !wantedKeys.has(labelKey(label.name)))
    .sort((left, right) => compareText(left.name, right.name));
  if (removeUnmanaged)
    for (const label of unmanaged)
      changes.push({ kind: "remove", liveName: label.name, live: label });
  return {
    changes,
    unmanaged: removeUnmanaged ? [] : unmanaged.map((label) => label.name),
  };
}

export function labelChangeField(change: LabelChange): string {
  return `labels.${change.kind === "create" ? change.wanted.name : change.liveName}`;
}

export function labelWrite(
  slug: RepositoryTarget,
  change: LabelChange,
): {
  readonly method: "POST" | "PATCH" | "DELETE";
  readonly endpoint: string;
  readonly payload?: unknown;
} {
  const collection = `${repoBase(slug)}/labels`;
  if (change.kind === "create")
    return { method: "POST", endpoint: collection, payload: change.wanted };
  const item = `${collection}/${encodeURIComponent(change.liveName)}`;
  if (change.kind === "remove") return { method: "DELETE", endpoint: item };
  return {
    method: "PATCH",
    endpoint: item,
    payload: {
      new_name: change.wanted.name,
      color: change.wanted.color,
      description: change.wanted.description,
    },
  };
}

export function unmanagedLabelsNote(names: readonly string[]): string {
  return `Unmanaged labels kept: ${names.join(", ")}. Pass --allow-remove-unmanaged-labels to remove them.`;
}

export function withLabelRemoval(
  command: string,
  removeUnmanaged: boolean | undefined,
): string {
  return removeUnmanaged === true
    ? `${command} --allow-remove-unmanaged-labels`
    : command;
}
