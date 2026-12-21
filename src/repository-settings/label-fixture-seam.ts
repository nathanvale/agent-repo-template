import type { SeamAction, SeamResult } from "./github-seam.ts";
import { isLabelColor } from "./labels.ts";
import { readText } from "./ruleset-record.ts";

export type FixtureLabel = {
  name: string;
  color: string;
  description: string | null;
};

export type LabelRequest = {
  readonly method: SeamAction;
  readonly clean: string;
  readonly query: string;
  readonly body: Record<string, unknown>;
};

export type LabelFixtureOutcome = {
  readonly result: SeamResult;
  readonly labels?: FixtureLabel[];
};

const sameName = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase();

const failure = (status: number, message: string): LabelFixtureOutcome => ({
  result: { status, body: { message }, message },
});

function invalidField(name: unknown, color: unknown): string | undefined {
  if (typeof name !== "string" || name.trim() === "") return "name";
  return isLabelColor(color) ? undefined : "color";
}

function listPage(
  labels: readonly FixtureLabel[],
  query: string,
): LabelFixtureOutcome {
  const params = new URLSearchParams(query);
  const perPage = Number(params.get("per_page") ?? 30);
  const start = (Number(params.get("page") ?? 1) - 1) * perPage;
  return {
    result: {
      status: 200,
      body: structuredClone(labels.slice(start, start + perPage)),
    },
  };
}

function create(
  labels: readonly FixtureLabel[],
  body: Record<string, unknown>,
): LabelFixtureOutcome {
  const invalid = invalidField(body["name"], body["color"]);
  if (invalid !== undefined)
    return failure(422, `Validation Failed: label ${invalid} is invalid`);
  const name = readText(body["name"]);
  if (labels.some((label) => sameName(label.name, name)))
    return failure(422, "Validation Failed: label already_exists");
  const created = {
    name,
    color: readText(body["color"]),
    description: readText(body["description"]),
  };
  return {
    result: { status: 201, body: structuredClone(created) },
    labels: [...labels, created],
  };
}

function change(
  labels: readonly FixtureLabel[],
  name: string,
  request: LabelRequest,
): LabelFixtureOutcome | undefined {
  const index = labels.findIndex((label) => sameName(label.name, name));
  const current = labels[index];
  if (current === undefined) return failure(404, "Not Found");
  if (request.method === "DELETE")
    return {
      result: { status: 204, body: null },
      labels: labels.filter((_, position) => position !== index),
    };
  if (request.method !== "PATCH") return undefined;
  const invalid = invalidField(
    request.body["new_name"] ?? current.name,
    request.body["color"] ?? current.color,
  );
  if (invalid !== undefined)
    return failure(422, `Validation Failed: label ${invalid} is invalid`);
  const updated = {
    name: readText(request.body["new_name"], current.name),
    color: readText(request.body["color"], current.color),
    description: readText(
      request.body["description"],
      current.description ?? "",
    ),
  };
  return {
    result: { status: 200, body: structuredClone(updated) },
    labels: labels.map((label, position) =>
      position === index ? updated : label,
    ),
  };
}

export function labelFixtureOutcome(
  labels: readonly FixtureLabel[],
  request: LabelRequest,
): LabelFixtureOutcome | undefined {
  const name = /\/labels\/([^/]+)$/.exec(request.clean)?.[1];
  if (name !== undefined)
    return change(labels, decodeURIComponent(name), request);
  if (request.method === "GET") return listPage(labels, request.query);
  if (request.method === "POST") return create(labels, request.body);
  return undefined;
}
