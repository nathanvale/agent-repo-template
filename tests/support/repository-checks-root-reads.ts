import { readFileSync } from "node:fs";
import { extractRootReadsFromSource } from "./repository-checks-root-reads-source.ts";
import { jsonObject } from "./turbo-fixture.ts";

const TURBO_EXTENDS = "$TURBO_EXTENDS$";
const TURBO_DEFAULT = "$TURBO_DEFAULT$";
const TURBO_ROOT_PREFIX = "$TURBO_ROOT$/";

export type TurboInputsConfig = {
  readonly rootTestInputs: readonly string[];
  readonly packageTestInputs: readonly string[];
  readonly globalDependencies: readonly string[];
};

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function readJsonObject(file: string): Record<string, unknown> {
  return jsonObject(JSON.parse(readFileSync(file, "utf8")));
}

export function readTurboInputs(
  rootTurboPath: string,
  packageTurboPath: string,
): TurboInputsConfig {
  const rootConfig = readJsonObject(rootTurboPath);
  const packageConfig = readJsonObject(packageTurboPath);
  const rootTest = jsonObject(jsonObject(rootConfig.tasks).test);
  const packageTest = jsonObject(jsonObject(packageConfig.tasks).test);
  return {
    rootTestInputs: stringArray(rootTest.inputs),
    packageTestInputs: stringArray(packageTest.inputs),
    globalDependencies: stringArray(rootConfig.globalDependencies),
  };
}

function rootPathCoveredBy(
  rootPath: string,
  packageTestInputs: readonly string[],
  globalDependencies: readonly string[],
): boolean {
  if (rootPath.startsWith("..")) return false;
  const rootPatterns = packageTestInputs
    .filter((entry) => entry.startsWith(TURBO_ROOT_PREFIX))
    .map((entry) => entry.slice(TURBO_ROOT_PREFIX.length));
  for (const pattern of [...rootPatterns, ...globalDependencies]) {
    if (new Bun.Glob(pattern).match(rootPath)) return true;
    if (
      pattern.endsWith("/**") &&
      rootPath === pattern.slice(0, -"/**".length)
    ) {
      return true;
    }
  }
  return (
    rootPath.startsWith("node_modules/") &&
    globalDependencies.includes("bun.lock")
  );
}

export function rootReadProblems(
  files: ReadonlyMap<string, string>,
  config: TurboInputsConfig,
): string[] {
  const problems: string[] = [];
  if (config.packageTestInputs[0] !== TURBO_EXTENDS) {
    problems.push(
      `packages/repository-checks/turbo.json tasks.test.inputs must start with ${TURBO_EXTENDS} so it inherits ${TURBO_DEFAULT} from root turbo.json.`,
    );
  }
  if (!config.rootTestInputs.includes(TURBO_DEFAULT)) {
    problems.push(
      `root turbo.json tasks.test.inputs must include ${TURBO_DEFAULT}.`,
    );
  }
  let resolvedReads = 0;
  for (const [file, text] of files) {
    for (const read of extractRootReadsFromSource(file, text)) {
      switch (read.kind) {
        case "unknown":
          problems.push(
            `${read.file}:${read.line} uses root or import.meta reference in unrecognized expression ${read.expression}, so its root input cannot be verified.`,
          );
          break;
        case "path":
          resolvedReads += 1;
          if (
            !rootPathCoveredBy(
              read.path,
              config.packageTestInputs,
              config.globalDependencies,
            )
          ) {
            problems.push(
              `${read.file}:${read.line} reads root path "${read.path}", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.`,
            );
          }
          break;
        default: {
          const unhandled: never = read;
          return unhandled;
        }
      }
    }
  }
  if (resolvedReads === 0 && problems.length === 0) {
    problems.push(
      "no root reads were found across the scanned files, so the root-read check cannot verify coverage.",
    );
  }
  return problems;
}
