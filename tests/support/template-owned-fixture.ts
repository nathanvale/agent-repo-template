import { afterAll, beforeAll } from "bun:test";
import { cpSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  invoke,
  requireSuccess,
  stageGeneratedRepository,
} from "./bootstrap-cli-fixture.ts";
import { ownedFolders } from "./fixture-files.ts";
import { git, gitEnv, inherited } from "./git-fixture.ts";
import { spawnBounded } from "./process.ts";
import { testFolder } from "./test-folder.ts";

export function generatedRepositories(): (layout?: string) => string {
  const folder = ownedFolders();
  const pristine: Record<string, string> = {};
  beforeAll(async () => {
    for (const [layout, options] of [
      ["one-package", []],
      ["workspace", ["--front-door-package", "packages/demo"]],
    ] as const) {
      const destination = join(testFolder("template-owned-pristine-"), "repo");
      requireSuccess(
        await invoke(
          "--destination",
          destination,
          "--source-packet",
          "https://example.test/source",
          ...options,
          "--json",
        ),
        `bootstrap the ${layout} repository`,
      );
      pristine[layout] = destination;
    }
  });
  afterAll(() => {
    for (const destination of Object.values(pristine))
      rmSync(join(destination, ".."), { recursive: true, force: true });
  });
  return (layout = "one-package") => {
    const repo = join(folder("template-owned-"), "repo");
    cpSync(pristine[layout] ?? "", repo, { recursive: true });
    stageGeneratedRepository(repo);
    git(repo, "commit", "--quiet", "--no-verify", "-m", "chore: base");
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    return repo;
  };
}

export function read(repo: string, path: string): string {
  return readFileSync(join(repo, path), "utf8");
}

export function jsonAt(repo: string, path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(read(repo, path));
  return typeof parsed === "object" && parsed !== null
    ? Object.fromEntries(Object.entries(parsed))
    : {};
}

export function ownedPathsOf(
  surface: Record<string, unknown>,
): Record<string, string> {
  const field = surface.templateOwnedPaths;
  const entries: Record<string, string> = {};
  if (typeof field === "object" && field !== null)
    for (const [path, entry] of Object.entries(field))
      if (typeof entry === "string") entries[path] = entry;
  return entries;
}

export function blobEntry(repo: string, path: string): string {
  return `100644 ${git(repo, "hash-object", "--", path).slice(0, 12)}`;
}

export async function checkTemplateOwned(repo: string, ...args: string[]) {
  const ran = await spawnBounded(
    [process.execPath, "scripts/check-template-owned-paths.ts", ...args],
    {
      cwd: repo,
      env: { ...inherited(), ...gitEnv, NO_COLOR: "1" },
      processGroup: true,
    },
  );
  return { exit: ran.exit, stderr: ran.stderr };
}
