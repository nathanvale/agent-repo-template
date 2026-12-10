import { commitIn } from "./git-fixture.ts";
import { cloneTemplateAtHead } from "./template-upgrade-fixture.ts";

export const TESTS_READING_INSTALLED_KERNEL = [
  "tests/add-on-start-up.test.ts",
  "tests/pointer-skills.test.ts",
] as const;

export function cloneTemplateWithoutInstalledKernelTests(
  folder: (prefix: string) => string,
): { readonly templateClone: string; readonly targetCommit: string } {
  const { templateClone } = cloneTemplateAtHead(folder);
  const { sha } = commitIn(
    templateClone,
    "drop the tests that read the installed kernel",
    Object.fromEntries(
      TESTS_READING_INSTALLED_KERNEL.map((path) => [
        `generated-repository/application/${path}`,
        null,
      ]),
    ),
  );
  return { templateClone, targetCommit: sha };
}
