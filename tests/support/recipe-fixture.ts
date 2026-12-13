import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  type BootstrapResult,
  bootstrapWithKernel,
  type KernelBootstrap,
} from "../../src/bootstrap/bootstrap.ts";
import { KernelRefusal } from "../../src/kernel/kernel.ts";
import {
  copiesOf,
  KERNEL_RECIPE,
  type Recipe,
} from "../../src/shared/recipe.ts";
import { readPublicSurface } from "../../scripts/public-surface.ts";
import { publicSurfaceFile } from "../../scripts/surface-match.ts";
import { listFiles } from "./bootstrap-cli-fixture.ts";
import { ownedFolders } from "./fixture-files.ts";
import { gitEnv } from "./git-fixture.ts";
import {
  declarationPathIn,
  firstLayout,
  kernelEntries,
  kernelRepository,
  type Layout,
} from "./kernel-repository-fixture.ts";

export type KernelRowRun = {
  readonly destination: string;
  readonly parent: string;
  readonly request: KernelBootstrap;
};

export function kernelRowFixture() {
  const folder = ownedFolders();
  return (layout: Layout = firstLayout): KernelRowRun => {
    const kernel = folder("kernel-row-kernel-");
    const commit = kernelRepository(kernel, kernelEntries(layout));
    const parent = join(folder("kernel-row-out-"), "nested");
    const destination = join(parent, "demo-app");
    return {
      destination,
      parent,
      request: {
        destination,
        name: "demo-app",
        sourcePacket: "/abs/packets/demo",
        kernel: { repository: kernel, commit },
        declarationPath: declarationPathIn(layout),
        lockfile: "none",
      },
    };
  };
}

function withIsolatedGit<Result>(work: () => Promise<Result>): Promise<Result> {
  return withEnvironment(gitEnv, work);
}

export async function withEnvironment<Result>(
  variables: Readonly<Record<string, string>>,
  work: () => Promise<Result>,
): Promise<Result> {
  const before = new Map(
    Object.keys(variables).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, variables);
  try {
    return await work();
  } finally {
    for (const [name, value] of before)
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
  }
}

export function bootstrapRow(
  request: KernelBootstrap,
): Promise<BootstrapResult> {
  return withIsolatedGit(() => bootstrapWithKernel(request));
}

export async function bootstrapRefusal(request: KernelBootstrap) {
  try {
    await bootstrapRow(request);
  } catch (error) {
    if (error instanceof KernelRefusal)
      return { code: error.code, message: error.message, repair: error.repair };
    throw error;
  }
  throw new Error("The bootstrap was not refused.");
}

export function leftBehind({
  parent,
}: KernelRowRun): readonly string[] | "no folder" {
  return existsSync(parent) ? readdirSync(parent) : "no folder";
}

export function generatedJson(destination: string, path: string) {
  const parsed: unknown = JSON.parse(
    readFileSync(join(destination, path), "utf8"),
  );
  return parsed;
}

export async function copiedPairs(
  root: string,
  recipe: Recipe,
): Promise<{ from: string; to: string }[]> {
  const pairs: { from: string; to: string }[] = [];
  for (const copy of copiesOf(recipe)) {
    const source = join(root, copy.from);
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (copy.only !== undefined && !copy.only.includes(entry.name)) continue;
      const paths = entry.isDirectory()
        ? await listFiles(source, entry.name)
        : [entry.name];
      pairs.push(
        ...paths.map((path) => ({
          from: join(source, path),
          to: join(copy.into, path),
        })),
      );
    }
  }
  return pairs;
}

export async function copiedFiles(
  root: string,
  recipe: Recipe,
): Promise<string[]> {
  return (await copiedPairs(root, recipe)).map(({ to }) => to);
}

// Interface: the generated repository paths that the template's public surface
// exports ship to, each through the Recipe copy that reads its folder; it
// ignores each copy's `only` list, so a copy that misses one is caught.
export function publicSurfaceCopies(
  root: string,
  recipe: Recipe = KERNEL_RECIPE,
): string[] {
  const { exports } = readPublicSurface(
    readFileSync(join(root, publicSurfaceFile), "utf8"),
  );
  const copies = copiesOf(recipe)
    .filter(({ from }) => from !== ".")
    .toSorted((one, other) => other.from.length - one.from.length);
  const shipped = new Set<string>();
  for (const pattern of exports)
    for (const path of new Bun.Glob(pattern).scanSync({ cwd: root })) {
      const copy = copies.find(({ from }) => path.startsWith(`${from}/`));
      if (copy === undefined)
        throw new Error(
          `${publicSurfaceFile} exports ${path}, which no Recipe copy reads. Repair: add a Recipe copy for its folder in src/shared/recipe.ts, or remove it from exports.`,
        );
      shipped.add(join(copy.into, path.slice(copy.from.length + 1)));
    }
  return [...shipped].toSorted();
}
