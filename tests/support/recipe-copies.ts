import {
  copiesOf,
  KERNEL_RECIPE,
  type RecipeCopy,
} from "../../src/shared/recipe.ts";

function copiedNames(
  from: string,
  into: RecipeCopy["into"],
): readonly string[] {
  const only = copiesOf(KERNEL_RECIPE).find(
    (copy) => copy.from === from && copy.into === into,
  )?.only;
  if (only === undefined)
    throw new Error(
      `KERNEL_RECIPE names no files to copy from ${from} into ${into}. Repair: restore that copy in src/shared/recipe.ts.`,
    );
  return only;
}

export const LINT_RULE_FILES = copiedNames("config", "config");
export const REPOSITORY_CHECK_FILES = copiedNames("scripts", "scripts").filter(
  (name) => name !== "test-run.ts",
);
export const REPOSITORY_SETTINGS_FILES = copiedNames(
  "src/repository-settings",
  "scripts/repository-settings",
);
export { KERNEL_RECIPE };
