import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STANDARDS_BLOCK } from "../../../src/shared/recipe.ts";
import {
  markedBlockOf,
  markedBlockRecord,
} from "../../../scripts/marked-block.ts";

export const standardsBlockName = STANDARDS_BLOCK;
export const recordedBlockFile =
  "tests/template/standards/standards-block-record.json";

export type RecordedCheck = {
  readonly name: string;
  readonly evidence?: string;
  readonly awaited?: string;
};

export type RecordedBlock = {
  readonly sha256: string;
  readonly ruleIds: readonly string[];
  readonly checks: readonly RecordedCheck[];
};

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? new Map(Object.entries(value)).get(key)
    : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function readRecordedBlock(text: string): RecordedBlock {
  const parsed: unknown = JSON.parse(text);
  const sha256 = field(parsed, "sha256");
  const checks: unknown = field(parsed, "checks");
  if (typeof sha256 !== "string" || !Array.isArray(checks))
    throw new Error(
      `${recordedBlockFile} needs a "sha256" string and a "checks" array. Repair: record the block again with the values the standards test prints.`,
    );
  return {
    sha256,
    ruleIds: stringList(field(parsed, "ruleIds")),
    checks: checks.flatMap((entry: unknown) => {
      const name = field(entry, "name");
      const evidence = field(entry, "evidence");
      const awaited = field(entry, "awaited");
      return typeof name === "string"
        ? [
            {
              name,
              ...(typeof evidence === "string" ? { evidence } : {}),
              ...(typeof awaited === "string" ? { awaited } : {}),
            },
          ]
        : [];
    }),
  };
}

export function ruleIdsOf(block: string): string[] {
  return [...block.matchAll(/^\|\s*(T\d+)\s*\|/gm)].map(([, id = ""]) => id);
}

export function leftOutChecks(block: string): string[] {
  const line = /The checks\s+that\s+enforce\s+them:\s+([\s\S]*?)\.\n/.exec(
    block,
  )?.[1];
  return (line ?? "")
    .replace(/\s+/g, " ")
    .split(/, (?:and )?/)
    .map((name) => name.replace(/^and /, "").trim())
    .filter((name) => name !== "");
}

function slug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

function guideLinkProblems(
  root: string,
  file: string,
  block: string,
): string[] {
  const anchors = new Set(
    [...block.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map(([, heading = ""]) =>
      slug(heading),
    ),
  );
  return [...block.matchAll(/\]\(([^)\s]+)\)/g)].flatMap(([, target = ""]) => {
    if (/^[a-z]+:/i.test(target)) return [];
    if (target.startsWith("#"))
      return anchors.has(target.slice(1))
        ? []
        : [
            `${file}: link ${target} names no heading in the block. Repair: link a heading the block has, or add the guide.`,
          ];
    const path = join(dirname(join(root, file)), target.split("#")[0] ?? "");
    return existsSync(path)
      ? []
      : [
          `${file}: link ${target} points to a path that does not exist. Repair: correct the link, or restore the file.`,
        ];
  });
}

function checkProblems(
  root: string,
  recorded: RecordedBlock,
  named: readonly string[],
): string[] {
  const recordedNames = recorded.checks.map(({ name }) => name);
  return [
    ...named
      .filter((name) => !recordedNames.includes(name))
      .map(
        (name) =>
          `the block names the check "${name}", which ${recordedBlockFile} does not list. Repair: list it with its evidence file or the ticket that will add it.`,
      ),
    ...recorded.checks.flatMap((check) => {
      if (!named.includes(check.name))
        return [
          `${recordedBlockFile} lists "${check.name}", which the block does not name. Repair: remove the entry.`,
        ];
      if (check.evidence !== undefined)
        return existsSync(join(root, check.evidence))
          ? []
          : [
              `${recordedBlockFile}: the evidence ${check.evidence} for "${check.name}" does not exist. Repair: restore the check, or correct the path.`,
            ];
      return check.awaited === undefined
        ? [
            `${recordedBlockFile}: "${check.name}" has neither evidence nor an awaiting ticket. Repair: name the file that holds the check, or the ticket that will add it.`,
          ]
        : [];
    }),
  ];
}

export function blockProblems(
  root: string,
  file: string,
  recorded: RecordedBlock,
): string[] {
  const block = markedBlockOf(
    readFileSync(join(root, file), "utf8"),
    standardsBlockName,
  );
  const ids = ruleIdsOf(block);
  const duplicated = ids.filter((id, at) => ids.indexOf(id) !== at);
  const dropped = recorded.ruleIds.filter((id) => !ids.includes(id));
  return [
    ...duplicated.map(
      (id) =>
        `${file}: rule ${id} appears twice. Repair: give each rule one row and a unique ID.`,
    ),
    ...dropped.map(
      (id) =>
        `${file}: rule ${id} is recorded and the block no longer has it. Repair: keep the ID so citations still point at it.`,
    ),
    ...(markedBlockRecord(block) === recorded.sha256
      ? []
      : [
          `${file}: the block's hash is ${markedBlockRecord(block)}, not the recorded ${recorded.sha256}. Repair: if the change is intended, record the new hash and rule IDs in ${recordedBlockFile}.`,
        ]),
    ...checkProblems(root, recorded, leftOutChecks(block)),
    ...guideLinkProblems(root, file, block),
  ];
}
