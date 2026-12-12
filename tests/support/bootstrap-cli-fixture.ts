import { git, initRepository } from "./git-fixture.ts";
import { afterEach } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { siblingKernel } from "./kernel-sibling.ts";
import { generatedCheckBound, spawnBounded } from "./process.ts";
import { testFolder } from "./test-folder.ts";

export const ROOT = resolve(import.meta.dir, "../..");

export function stageGeneratedRepository(destination: string): void {
  initRepository(destination);
  const paths = git(
    destination,
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  )
    .split("\0")
    .filter(Boolean);
  git(destination, "add", "--", ...paths);
}

export function parsePackage(text: string) {
  const value: unknown = JSON.parse(text);
  return value as {
    name: string;
    devEngines: { packageManager: { version: string } };
    scripts: Record<string, string>;
    devDependencies: Record<string, string>;
    catalog: Record<string, string>;
  };
}

export interface Invocation {
  exitCode: number;
  stderr: string;
  stdout: string;
}

export function runIn(
  cwd: string,
  args: string[],
  env: Record<string, string>,
  boundMilliseconds?: number,
): Promise<Invocation> {
  return runCommand(
    cwd,
    [process.execPath, ...args],
    { ...process.env, ...env },
    boundMilliseconds,
  );
}

export function runCheck(cwd: string): Promise<Invocation> {
  return runIn(cwd, ["run", "check"], {}, generatedCheckBound);
}

export async function runCommand(
  cwd: string,
  command: string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  boundMilliseconds?: number,
): Promise<Invocation> {
  const { exit, stdout, stderr } = await spawnBounded(command, {
    cwd,
    env: { ...env, NO_COLOR: "1" },
    processGroup: true,
    boundMilliseconds,
  });
  return { exitCode: exit, stderr, stdout };
}

export function invoke(...args: string[]): Promise<Invocation> {
  return invokeIn(ROOT, process.env, args);
}

export async function invokeIn(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
): Promise<Invocation> {
  return runCommand(
    root,
    [process.execPath, "run", "src/bootstrap/bootstrap.ts", ...args],
    { ...env, KERNEL_REPOSITORY: siblingKernel(root, env) },
  );
}

export async function listFiles(root: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(root, prefix), {
    withFileTypes: true,
  })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(root, path)));
    } else {
      files.push(path);
    }
  }
  return files.sort();
}

export function requireSuccess(result: Invocation, operation: string): void {
  if (result.exitCode !== 0) {
    throw new Error(
      `${operation} failed with exit ${result.exitCode}: ${result.stderr}\n${result.stdout}`,
    );
  }
}

export function bootstrapCliFixture() {
  const scratchRoots: string[] = [];

  function temporaryRoot(): string {
    const root = testFolder("bootstrap-cli-");
    scratchRoots.push(root);
    return root;
  }

  afterEach(async () => {
    await Promise.all(
      scratchRoots
        .splice(0)
        .map((root) => rm(root, { force: true, recursive: true })),
    );
  });

  return temporaryRoot;
}
