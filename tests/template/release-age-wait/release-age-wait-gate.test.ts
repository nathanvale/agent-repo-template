import { afterAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitIn, git, initRepository } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { runFrontDoor } from "../front-door/front-door-fixture.ts";

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

const fixedNow = "2026-12-04T12:00:00.000Z";
const youngPublishedAt = "2026-12-02T15:09:00.000Z";
const youngAllowedAt = "2026-12-05T15:09:00.000Z";
const oldPublishedAt = "2026-11-20T00:00:00.000Z";

function basePackageJson(
  dependencies: Record<string, string> = { fallow: "3.51.0" },
): string {
  return `${JSON.stringify(
    {
      name: "fixture-template",
      version: "0.1.0",
      devDependencies: dependencies,
    },
    null,
    2,
  )}\n`;
}

function baseLockfile(packages: Record<string, unknown[]> = {}): string {
  return `${JSON.stringify(
    {
      lockfileVersion: 3,
      configVersion: 1,
      workspaces: { "": { name: "fixture-template" } },
      packages,
    },
    null,
    2,
  )}\n`;
}

function createFixtureRepo(options: {
  readonly bunfig?: string;
  readonly baseFiles?: Record<string, string>;
  readonly branchFiles?: Record<string, string>;
  readonly times?: Record<string, unknown>;
  readonly rawTimesText?: string;
  readonly omitTimesFile?: boolean;
}): {
  readonly repo: string;
  readonly baseSha: string;
  readonly timesFile: string;
} {
  const repo = testFolder("release-age-wait-gate-");
  folders.push(repo);
  initRepository(repo);
  const { sha: baseSha } = commitIn(repo, "base", {
    "bunfig.toml": options.bunfig ?? '[install]\nminimumReleaseAge = "3d"\n',
    "package.json": basePackageJson(),
    "generated-repository/settings/package.json": basePackageJson(),
    "bun.lock": baseLockfile({
      fallow: ["fallow@3.51.0", "", {}, "sha512-base"],
    }),
    ...options.baseFiles,
  });
  git(repo, "update-ref", "refs/remotes/origin/main", baseSha);
  if (options.branchFiles !== undefined) {
    commitIn(repo, "branch", options.branchFiles);
  }
  const timesFolder = testFolder("release-age-wait-times-");
  folders.push(timesFolder);
  const timesFile = join(timesFolder, "times.json");
  if (!options.omitTimesFile) {
    writeFileSync(
      timesFile,
      options.rawTimesText ?? JSON.stringify(options.times ?? {}),
    );
  }
  return { repo, baseSha, timesFile };
}

function runGate(
  repo: string,
  base: string,
  timesFile: string,
  now = fixedNow,
) {
  const ran = runFrontDoor(
    ["release-age-wait", "gate", "--root", repo, "--base", base, "--json"],
    {
      RELEASE_AGE_WAIT_TIMES_FILE: timesFile,
      RELEASE_AGE_WAIT_NOW: now,
    },
  );
  const parsed: unknown =
    ran.stdout.trim() === "" ? null : JSON.parse(ran.stdout);
  const result: unknown =
    parsed === null ? null : Reflect.get(Object(parsed), "result");
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout,
    stderr: ran.stderr,
    body: parsed,
    result,
    message:
      parsed === null ? "" : String(Reflect.get(Object(parsed), "message")),
  };
}

describe("release-age-wait gate via front door", () => {
  test("refuses a young pinned version in package.json with package, version, publish time, allowed time and Repair", () => {
    const { repo, baseSha, timesFile } = createFixtureRepo({
      branchFiles: {
        "package.json": basePackageJson({ fallow: "3.52.0" }),
      },
      times: {
        fallow: { "3.52.0": youngPublishedAt },
      },
    });
    const ran = runGate(repo, baseSha, timesFile);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(ran.result).toMatchObject({
      causeCode: "DOMAIN_RELEASE_AGE_WAIT_UNMET",
      outcome: "refused",
    });
    expect(ran.message).toContain("fallow");
    expect(ran.message).toContain("3.52.0");
    expect(ran.message).toContain(youngPublishedAt);
    expect(ran.message).toContain(youngAllowedAt);
    expect(ran.message).toContain("Repair:");
    expect(ran.message).toContain("wait until");
    expect(ran.message).toContain("pin the previous version");
  });

  test("refuses a young pinned version in generated-repository/settings/package.json even when already present in root package.json at base", () => {
    const { repo, baseSha, timesFile } = createFixtureRepo({
      baseFiles: {
        "package.json": basePackageJson({ fallow: "3.52.0" }),
        "generated-repository/settings/package.json": basePackageJson({
          fallow: "3.51.0",
        }),
      },
      branchFiles: {
        "generated-repository/settings/package.json": basePackageJson({
          fallow: "3.52.0",
        }),
      },
      times: {
        fallow: { "3.52.0": youngPublishedAt },
      },
    });
    const ran = runGate(repo, baseSha, timesFile);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(ran.result).toMatchObject({
      causeCode: "DOMAIN_RELEASE_AGE_WAIT_UNMET",
      outcome: "refused",
    });
    expect(ran.message).toContain("fallow@3.52.0");
    expect(ran.message).toContain(youngAllowedAt);
  });

  test("passes an old-enough pinned version", () => {
    const { repo, baseSha, timesFile } = createFixtureRepo({
      branchFiles: {
        "package.json": basePackageJson({ fallow: "3.52.0" }),
      },
      times: {
        fallow: { "3.52.0": oldPublishedAt },
      },
    });
    const ran = runGate(repo, baseSha, timesFile);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(0);
    expect(ran.result).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      outcome: "success",
    });
  });

  test("passes when pins are unchanged against the base", () => {
    const { repo, baseSha, timesFile } = createFixtureRepo({
      times: {
        fallow: { "3.51.0": youngPublishedAt },
      },
    });
    const ran = runGate(repo, baseSha, timesFile);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(0);
    expect(ran.result).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      outcome: "success",
    });
  });

  test("refuses a young transitive package version added to bun.lock", () => {
    const { repo, baseSha, timesFile } = createFixtureRepo({
      branchFiles: {
        "bun.lock": baseLockfile({
          fallow: ["fallow@3.51.0", "", {}, "sha512-base"],
          "fallow/tiny-dep": ["tiny-dep@1.2.3", "", {}, "sha512-new"],
        }),
      },
      times: {
        "tiny-dep": { "1.2.3": youngPublishedAt },
      },
    });
    const ran = runGate(repo, baseSha, timesFile);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(ran.result).toMatchObject({
      causeCode: "DOMAIN_RELEASE_AGE_WAIT_UNMET",
      outcome: "refused",
    });
    expect(ran.message).toContain("tiny-dep");
    expect(ran.message).toContain("1.2.3");
    expect(ran.message).toContain(youngPublishedAt);
    expect(ran.message).toContain(youngAllowedAt);
  });

  test.each([
    "bun.lock",
    "generated-repository/bun.lock",
    "generated-repository/workspace/bun.lock",
  ])(
    "refuses a young package version planted in %s, a lockfile the template keeps",
    (path) => {
      const { repo, baseSha, timesFile } = createFixtureRepo({
        baseFiles: {
          [path]: baseLockfile({
            fallow: ["fallow@3.51.0", "", {}, "sha512-base"],
          }),
        },
        branchFiles: {
          [path]: baseLockfile({
            fallow: ["fallow@3.51.0", "", {}, "sha512-base"],
            "fallow/tiny-dep": ["tiny-dep@1.2.3", "", {}, "sha512-new"],
          }),
        },
        times: {
          "tiny-dep": { "1.2.3": youngPublishedAt },
        },
      });
      const ran = runGate(repo, baseSha, timesFile);
      expect(
        { exitCode: ran.exitCode, result: ran.result },
        `${ran.stderr}${ran.stdout}`,
      ).toMatchObject({
        exitCode: 3,
        result: {
          causeCode: "DOMAIN_RELEASE_AGE_WAIT_UNMET",
          outcome: "refused",
        },
      });
      expect(ran.message).toContain(`tiny-dep@1.2.3 (${path}) published`);
      expect(ran.message).toContain(youngAllowedAt);
    },
  );

  test("reads minimumReleaseAge from bunfig.toml in Nh and numeric seconds forms", () => {
    const publishTwoHoursAgo = "2026-12-04T10:00:00.000Z";
    const hoursFixture = createFixtureRepo({
      bunfig: '[install]\nminimumReleaseAge = "4h"\n',
      branchFiles: {
        "package.json": basePackageJson({ fallow: "3.52.0" }),
      },
      times: {
        fallow: { "3.52.0": publishTwoHoursAgo },
      },
    });
    const hoursRefused = runGate(
      hoursFixture.repo,
      hoursFixture.baseSha,
      hoursFixture.timesFile,
    );
    expect(
      hoursRefused.exitCode,
      `${hoursRefused.stderr}${hoursRefused.stdout}`,
    ).toBe(3);
    expect(hoursRefused.message).toContain("2026-12-04T14:00:00.000Z");

    const secondsFixture = createFixtureRepo({
      bunfig: "[install]\nminimumReleaseAge = 3600\n",
      branchFiles: {
        "package.json": basePackageJson({ fallow: "3.52.0" }),
      },
      times: {
        fallow: { "3.52.0": publishTwoHoursAgo },
      },
    });
    const secondsPassed = runGate(
      secondsFixture.repo,
      secondsFixture.baseSha,
      secondsFixture.timesFile,
    );
    expect(
      secondsPassed.exitCode,
      `${secondsPassed.stderr}${secondsPassed.stdout}`,
    ).toBe(0);
  });

  test("fails with cause and Repair when the registry cannot be read", () => {
    const { repo, baseSha, timesFile } = createFixtureRepo({
      branchFiles: {
        "package.json": basePackageJson({ fallow: "3.52.0" }),
      },
      omitTimesFile: true,
    });
    const ran = runGate(repo, baseSha, timesFile);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(ran.result).toMatchObject({
      causeCode: "DOMAIN_RELEASE_AGE_WAIT_REGISTRY_FAILED",
      outcome: "refused",
    });
    expect(ran.message).toContain("Repair:");
  });

  test("fails with cause and Repair when a package version has no publish time", () => {
    const { repo, baseSha, timesFile } = createFixtureRepo({
      branchFiles: {
        "package.json": basePackageJson({ fallow: "3.52.0" }),
      },
      times: {
        fallow: { "3.51.0": oldPublishedAt },
      },
    });
    const ran = runGate(repo, baseSha, timesFile);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(ran.result).toMatchObject({
      causeCode: "DOMAIN_RELEASE_AGE_WAIT_PUBLISH_TIME_MISSING",
      outcome: "refused",
    });
    expect(ran.message).toContain("fallow@3.52.0");
    expect(ran.message).toContain("Repair:");
  });

  test("fails with cause and Repair when minimumReleaseAge in bunfig.toml is malformed", () => {
    const { repo, baseSha, timesFile } = createFixtureRepo({
      bunfig: '[install]\nminimumReleaseAge = "three-days"\n',
      branchFiles: {
        "package.json": basePackageJson({ fallow: "3.52.0" }),
      },
      times: {
        fallow: { "3.52.0": oldPublishedAt },
      },
    });
    const ran = runGate(repo, baseSha, timesFile);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(ran.result).toMatchObject({
      causeCode: "DOMAIN_RELEASE_AGE_WAIT_CONFIG_UNREADABLE",
      outcome: "refused",
    });
    expect(ran.message).toContain("minimumReleaseAge");
    expect(ran.message).toContain("Repair:");
  });
});
