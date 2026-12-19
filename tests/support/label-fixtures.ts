import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FixtureState } from "../../src/repository-settings/github-fixture-seam.ts";
import {
  isPlainRecord,
  ownField,
} from "../../src/repository-settings/settings-definition.ts";
import { ROOT } from "./bootstrap-cli-fixture.ts";

export const labelSlug = {
  repositoryOwner: "nathanvale",
  name: "agent-content-studio",
};

const fixturesDir = join(
  ROOT,
  "tests",
  "template",
  "repository-settings",
  "fixtures",
);

export type Label = { name: string; color: string; description: string | null };

export const seeded: readonly Label[] = [
  {
    name: "needs-triage",
    color: "fbca04",
    description: "The repository owner evaluates it next",
  },
  {
    name: "needs-info",
    color: "d876e3",
    description: "Waiting on the reporter for more information",
  },
  {
    name: "ready-for-agent",
    color: "0e8a16",
    description: "Fully specified; an agent can build it unwatched",
  },
  {
    name: "ready-for-human",
    color: "1d76db",
    description: "A person builds or decides it",
  },
  { name: "wontfix", color: "ffffff", description: "Closed without action" },
  {
    name: "wayfinder:map",
    color: "5319e7",
    description:
      "Wayfinder map: one issue holding Notes, Decisions so far and Fog, with child tickets",
  },
  {
    name: "wayfinder:research",
    color: "1d76db",
    description: "Wayfinder ticket: find out what is true",
  },
  {
    name: "wayfinder:prototype",
    color: "fbca04",
    description:
      "Wayfinder ticket: build a throwaway to answer a design question",
  },
  {
    name: "wayfinder:grilling",
    color: "d93f0b",
    description: "Wayfinder ticket: settle a decision with the owner",
  },
  {
    name: "wayfinder:task",
    color: "0e8a16",
    description: "Wayfinder ticket: build or change something",
  },
  { name: "bug", color: "d73a4a", description: "Something isn't working" },
  {
    name: "enhancement",
    color: "a2eeef",
    description: "New feature or request",
  },
];

export function seededLabel(name: string): Label {
  const found = seeded.find((label) => label.name === name);
  if (found === undefined)
    throw new Error(
      `No seeded label ${name}. Repair: name a label from seeded in labels.test.ts.`,
    );
  return found;
}

export const githubDefault: Label = {
  name: "documentation",
  color: "0075ca",
  description: "Improvements or additions to documentation",
};

export function matchingState(labels: readonly Label[]): FixtureState {
  const parsed: unknown = JSON.parse(
    readFileSync(join(fixturesDir, "template-settings.json"), "utf8"),
  );
  const repository = ownField(parsed, "repository");
  if (!isPlainRecord(parsed) || !isPlainRecord(repository))
    throw new Error(
      "fixtures/template-settings.json has no repository object. Repair: restore it from git.",
    );
  return {
    ...parsed,
    repository,
    labels: labels.map((label) => ({ ...label })),
  };
}
