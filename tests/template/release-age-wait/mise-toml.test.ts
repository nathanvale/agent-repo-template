import { afterAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runReleaseAgeWaitCheck } from "../../../src/release-age-wait/release-age-wait.ts";
import { commitIn, git, initRepository } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function gitRunner(repo: string) {
  return (args: readonly string[]) => {
    try {
      const stdout = git(repo, ...args);
      return Promise.resolve({ ok: true as const, stdout, stderr: "" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return Promise.resolve({
        ok: false as const,
        detail,
        stdout: "",
        stderr: detail,
      });
    }
  };
}

function createMiseRepo(options: {
  readonly baseMiseToml: string;
  readonly nextMiseToml: string;
  readonly bunPublishTime: string;
}): {
  readonly repo: string;
  readonly baseSha: string;
  readonly timesFile: string;
} {
  const repo = testFolder("release-age-wait-mise-");
  folders.push(repo);
  initRepository(repo);
  const { sha: baseSha } = commitIn(repo, "base", {
    "bunfig.toml": 'env = false\n\n[install]\nminimumReleaseAge = "3d"\n',
    "mise.toml": options.baseMiseToml,
  });

  writeFileSync(join(repo, "mise.toml"), options.nextMiseToml);
  const timesFile = join(repo, "recorded-times.json");
  writeFileSync(
    timesFile,
    JSON.stringify({ bun: { "1.4.6": options.bunPublishTime } }),
  );
  return { repo, baseSha, timesFile };
}

describe("release-age-wait reads mise.toml", () => {
  test("non-exact mise.toml [tools].bun returns refused cleanly", async () => {
    const fixture = createMiseRepo({
      baseMiseToml: 'min_version = "2026.11.13"\n\n[tools]\nbun = "1.4.5"\n',
      nextMiseToml: 'min_version = "2026.11.13"\n\n[tools]\nbun = "latest"\n',
      bunPublishTime: "2026-12-01T00:00:00.000Z",
    });

    const result = await runReleaseAgeWaitCheck({
      git: gitRunner(fixture.repo),
      root: fixture.repo,
      base: fixture.baseSha,
      environment: {
        RELEASE_AGE_WAIT_TIMES_FILE: fixture.timesFile,
        RELEASE_AGE_WAIT_NOW: "2026-12-10T00:00:00.000Z",
      },
    });
    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.cause).toBe("DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE");
      expect(result.message).toContain("mise.toml");
    }
  });

  test("clock-injected mise.toml Bun bump fails at 2d 23h naming publish and allowed times and passes at 3d 0h", async () => {
    const publishedAt = "2026-12-01T00:00:00.000Z";
    const allowedAt = "2026-12-04T00:00:00.000Z";
    const twoDays23Hours = "2026-12-03T23:00:00.000Z";
    const threeDays = "2026-12-04T00:00:00.000Z";
    const fixture = createMiseRepo({
      baseMiseToml: 'min_version = "2026.11.13"\n\n[tools]\nbun = "1.4.5"\n',
      nextMiseToml: 'min_version = "2026.11.13"\n\n[tools]\nbun = "1.4.6"\n',
      bunPublishTime: publishedAt,
    });

    const tooYoung = await runReleaseAgeWaitCheck({
      git: gitRunner(fixture.repo),
      root: fixture.repo,
      base: fixture.baseSha,
      environment: {
        RELEASE_AGE_WAIT_TIMES_FILE: fixture.timesFile,
        RELEASE_AGE_WAIT_NOW: twoDays23Hours,
      },
    });
    expect(tooYoung.kind).toBe("unmet");
    if (tooYoung.kind === "unmet") {
      expect(tooYoung.message).toContain("bun@1.4.6");
      expect(tooYoung.message).toContain("mise.toml");
      expect(tooYoung.message).toContain(publishedAt);
      expect(tooYoung.message).toContain(allowedAt);
    }

    const oldEnough = await runReleaseAgeWaitCheck({
      git: gitRunner(fixture.repo),
      root: fixture.repo,
      base: fixture.baseSha,
      environment: {
        RELEASE_AGE_WAIT_TIMES_FILE: fixture.timesFile,
        RELEASE_AGE_WAIT_NOW: threeDays,
      },
    });
    expect(oldEnough.kind).toBe("ok");
  });

  test("malformed mise.toml returns refused cleanly instead of throwing", async () => {
    const fixture = createMiseRepo({
      baseMiseToml: 'min_version = "2026.11.13"\n\n[tools]\nbun = "1.4.5"\n',
      nextMiseToml: "[tools\nbun = 1.4.6\n",
      bunPublishTime: "2026-12-01T00:00:00.000Z",
    });

    const result = await runReleaseAgeWaitCheck({
      git: gitRunner(fixture.repo),
      root: fixture.repo,
      base: fixture.baseSha,
      environment: {
        RELEASE_AGE_WAIT_TIMES_FILE: fixture.timesFile,
        RELEASE_AGE_WAIT_NOW: "2026-12-10T00:00:00.000Z",
      },
    });
    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.cause).toBe("DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE");
      expect(result.message).toContain("mise.toml");
    }
  });
});
