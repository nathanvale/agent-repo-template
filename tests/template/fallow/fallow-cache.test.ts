import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type FallowCacheCheck,
  fallowCache,
} from "../../../src/doctor/fallow-cache.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const locked: string[] = [];

afterEach(() => {
  for (const path of locked.splice(0)) chmodSync(path, 0o755);
});

const folder = ownedFolders();

const fallowCacheLimitBytes = 512 * 1024 * 1024;

function cacheOf(bytes: number): string {
  const root = folder("fallow-cache-");
  const cache = join(root, ".fallow", "audit");
  mkdirSync(cache, { recursive: true });
  const file = join(cache, "entries.bin");
  writeFileSync(file, "");
  truncateSync(file, bytes);
  return root;
}

function check(root: string): FallowCacheCheck {
  return fallowCache(root);
}

describe("the Doctor's Fallow cache check", () => {
  test("a missing cache folder is fine", () => {
    const result = check(folder("fallow-cache-"));
    expect(result.status).toBe("ok");
    expect(result.detail).toContain("does not exist yet");
  });

  test("a cache at the limit passes", () => {
    const result = check(cacheOf(fallowCacheLimitBytes));
    expect(result.status).toBe("ok");
    expect(result.detail).toContain("512 MB, within 512 MB");
  });

  test("a planted 512 MB cache plus one byte warns, reading above the limit", () => {
    const root = cacheOf(fallowCacheLimitBytes + 1);
    const result = check(root);
    expect(result.status).toBe("WARN");
    expect(result.detail).toContain("holds 513 MB, above 512 MB");
    expect(result.detail).toContain(
      `Repair: bunx fallow audit-cache prune --root ${root}`,
    );
  });

  test("a cache never reads a size equal to the limit while above it", () => {
    const { detail } = check(cacheOf(fallowCacheLimitBytes + 1));
    expect(detail).not.toContain("holds 512 MB");
  });

  test("the repair quotes a repository path that a shell would split", () => {
    const parent = folder("fallow cache ");
    const root = join(parent, "it's here");
    mkdirSync(join(root, ".fallow"), { recursive: true });
    writeFileSync(join(root, ".fallow", "entries.bin"), "");
    truncateSync(
      join(root, ".fallow", "entries.bin"),
      fallowCacheLimitBytes + 1,
    );
    expect(check(root).detail).toContain(
      `--root '${root.replaceAll("'", "'\\''")}'`,
    );
  });

  test("an unreadable cache folder gives its own warning naming the folder, never a size of zero", () => {
    const root = cacheOf(1024);
    const cache = join(root, ".fallow");
    chmodSync(cache, 0o000);
    locked.push(cache);
    const result = check(root);
    expect(result.status).toBe("WARN");
    expect(result.detail).toContain(`${cache} could not be read`);
    expect(result.detail).toContain("size is unknown");
    expect(result.detail).not.toContain("0 MB");
  });

  test("an unreadable folder inside the cache gives the same warning", () => {
    const root = cacheOf(1024);
    const inner = join(root, ".fallow", "audit");
    chmodSync(inner, 0o000);
    locked.push(inner);
    expect(check(root).status).toBe("WARN");
  });
});
