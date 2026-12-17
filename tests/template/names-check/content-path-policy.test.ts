import { expect, test } from "bun:test";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  check,
  namesCheckFixture,
  put,
  unknownPathLine,
} from "./names-check-fixture.ts";

const { plainWordsRepository } = namesCheckFixture();

function surface(extra: object): string {
  return JSON.stringify({
    exports: ["src/*.ts"],
    consumedExports: [],
    importers: [],
    ...extra,
  });
}

function repositoryWithNote(): string {
  const root = plainWordsRepository();
  put(root, publicSurfaceFile, surface({ contentPaths: ["wiki/**/*.md"] }));
  put(root, "wiki/fender.md", "# A note\n");
  git(root, "add", "--", publicSurfaceFile, "wiki/fender.md");
  git(root, "commit", "--quiet", "-m", "note");
  return root;
}

async function stagedAndAgainst(root: string): Promise<string[]> {
  return [
    (await check(root, ["--staged"])).stderr,
    (await check(root, ["--against", "HEAD"])).stderr,
  ];
}

test(
  "a note the base exempted supplies no base word once its content path is removed",
  async () => {
    const root = repositoryWithNote();
    put(root, publicSurfaceFile, surface({}));
    put(root, "src/fender.ts", "export {};\n");
    git(root, "add", "--", publicSurfaceFile, "src/fender.ts");
    for (const stderr of await stagedAndAgainst(root))
      expect(stderr).toContain(unknownPathLine("src/fender.ts", "fender"));
  },
  processWatchdog(2),
);

test(
  "a note a narrowed content path no longer matches is judged as a new name",
  async () => {
    const root = repositoryWithNote();
    put(
      root,
      publicSurfaceFile,
      surface({
        contentPaths: ["wiki/notes/*.md"],
        approved: { contentPaths: { "wiki/notes/*.md": "MAG-1" } },
      }),
    );
    git(root, "add", "--", publicSurfaceFile);
    for (const stderr of await stagedAndAgainst(root)) {
      expect(stderr).toContain(unknownPathLine("wiki", "wiki"));
      expect(stderr).toContain(unknownPathLine("wiki/fender.md", "fender"));
    }
  },
  processWatchdog(2),
);
