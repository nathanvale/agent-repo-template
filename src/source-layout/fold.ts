import { posix } from "node:path";

export type FoldCheckResult =
  | {
      readonly kind: "accepted";
      readonly folds: ReadonlyMap<string, string>;
    }
  | {
      readonly kind: "fold-refused";
      readonly detail: string;
    };

export interface FoldCheckInput {
  readonly deletedPaths: ReadonlySet<string>;
  readonly existsAtHead: (path: string) => Promise<boolean>;
}

type ParsedFolds =
  | { readonly kind: "parsed"; readonly folds: ReadonlyMap<string, string> }
  | { readonly kind: "fold-refused"; readonly detail: string };

function isNormalRelativePath(path: string): boolean {
  return (
    !posix.isAbsolute(path) &&
    posix.normalize(path) === path &&
    path.split("/").every((segment) => segment !== "." && segment !== "..")
  );
}

function parseFolds(declared: readonly string[]): ParsedFolds {
  const folds = new Map<string, string>();
  for (const text of declared) {
    const [oldPath, newPath, ...extra] = text.split("=");
    if (!oldPath || !newPath || extra.length > 0) {
      return {
        kind: "fold-refused",
        detail: `--fold ${JSON.stringify(text)} is not <old path>=<new path>`,
      };
    }
    const bent = [oldPath, newPath].find((path) => !isNormalRelativePath(path));
    if (bent !== undefined) {
      return {
        kind: "fold-refused",
        detail: `--fold ${JSON.stringify(text)}: ${bent} is not a repository-relative path in normal form`,
      };
    }
    if (folds.has(oldPath)) {
      return {
        kind: "fold-refused",
        detail: `--fold names ${oldPath} more than once`,
      };
    }
    folds.set(oldPath, newPath);
  }
  return { kind: "parsed", folds };
}

export async function checkFolds(
  declared: readonly string[],
  input: FoldCheckInput,
): Promise<FoldCheckResult> {
  const parsed = parseFolds(declared);
  if (parsed.kind === "fold-refused") return parsed;
  const refusals: string[] = [];
  for (const [oldPath, newPath] of parsed.folds) {
    const fold = `--fold ${oldPath}=${newPath}`;
    if (!input.deletedPaths.has(oldPath)) {
      refusals.push(`${fold}: ${oldPath} is not deleted since the merge base`);
    }
    if (!(await input.existsAtHead(newPath))) {
      refusals.push(`${fold}: ${newPath} does not exist at head`);
    }
  }
  if (refusals.length > 0) {
    return { kind: "fold-refused", detail: refusals.join("; ") };
  }
  return { kind: "accepted", folds: parsed.folds };
}
