import { expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doctor } from "../../../src/doctor.ts";
import { repositorySettingsDriftChecks } from "../../../src/repository-settings/doctor-drift.ts";
import { commandSeam } from "../../../src/repository-settings/github-seam.ts";
import {
  planRepositorySettings,
  readRuleSuites,
} from "../../../src/repository-settings/settings-apply.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const templateSlug = {
  repositoryOwner: "nathanvale",
  name: "agent-repo-template",
};

const stubBun = async (args: readonly string[]) => {
  await Promise.resolve();
  if (args[0] === "--version")
    return { stdout: "1.4.4\n", stderr: "", exitCode: 0, timedOut: false };
  return { stdout: "{}\n", stderr: "", exitCode: 0, timedOut: false };
};

test("missing gh on PATH returns a failed SeamResult, warns in Doctor with an install Repair, and refuses cleanly in generated repo-settings", async () => {
  const seam = commandSeam(ROOT, { PATH: "" });
  const result = await seam.request(
    "GET",
    "/repos/nathanvale/agent-repo-template",
  );
  expect(result.status).toBe(0);
  expect(result.body).toBeNull();
  expect(result.message).toContain("gh executable not found on PATH");

  const warnings = await repositorySettingsDriftChecks(ROOT, {
    seam,
    slug: templateSlug,
  });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.status).toBe("WARN");
  expect(warnings[0]?.check).toBe("repo-settings");
  expect(warnings[0]?.detail).toContain("GitHub CLI (gh)");
  expect(warnings[0]?.detail).toContain("Repair: install GitHub CLI (gh)");

  const report = await doctor(
    ROOT,
    stubBun,
    { environment: { AGENT: "1", NO_COLOR: "1" } },
    { seam, slug: templateSlug },
  );
  expect(report.ready).toBe(true);
  const doctorWarning = report.results.find(
    (item) => item.check === "repo-settings",
  );
  expect(doctorWarning?.status).toBe("WARN");
  expect(doctorWarning?.detail).toContain("Repair: install GitHub CLI (gh)");

  const explained = await readRuleSuites(seam, templateSlug);
  expect(explained.ok).toBe(false);
  if (!explained.ok) {
    expect(explained.repair).toContain("install GitHub CLI (gh)");
  }

  const genTemp = folder("gen-missing-gh-");
  mkdirSync(join(genTemp, "scripts", "repository-settings"), {
    recursive: true,
  });
  cpSync(
    join(ROOT, "generated-repository", "scripts", "repo-settings.ts"),
    join(genTemp, "scripts", "repo-settings.ts"),
  );
  for (const name of [
    "github-seam.ts",
    "settings-apply.ts",
    "settings-definition.ts",
    "settings-drift.ts",
    "settings-read.ts",
  ]) {
    cpSync(
      join(ROOT, "src", "repository-settings", name),
      join(genTemp, "scripts", "repository-settings", name),
    );
  }
  const genRun = Bun.spawnSync(
    [
      process.execPath,
      join(genTemp, "scripts", "repo-settings.ts"),
      "--plan",
      "--repo",
      "nathanvale/agent-repo-template",
      "--root",
      ROOT,
    ],
    {
      env: { PATH: "" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(genRun.exitCode).toBe(3);
  const stderr = genRun.stderr.toString();
  expect(stderr).toContain("GitHub CLI (gh)");
  expect(stderr).toContain("Repair: install GitHub CLI (gh)");
});

test("GitHub Actions without GH_TOKEN gives one plain warning with a Repair and no HTTP 0", async () => {
  const fakeBin = folder("fake-gh-actions-");
  const fakeGh = join(fakeBin, "gh");
  writeFileSync(
    fakeGh,
    [
      "#!/bin/sh",
      "printf '%s\\n' 'To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable. Example:' '  env:' '    GH_TOKEN: ${{ github.token }}' >&2",
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(fakeGh, 0o755);

  const seam = commandSeam(ROOT, { PATH: `${fakeBin}:/bin:/usr/bin` });
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(false);
  if (!planned.ok) {
    expect(planned.kind).toBe("not-authenticated");
    expect(planned.message).not.toContain("HTTP 0");
    expect(planned.repair).toContain("GH_TOKEN");
  }

  const warnings = await repositorySettingsDriftChecks(ROOT, {
    seam,
    slug: templateSlug,
  });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.status).toBe("WARN");
  expect(warnings[0]?.check).toBe("repo-settings");
  expect(warnings[0]?.detail).not.toContain("HTTP 0");
  expect(warnings[0]?.detail).not.toContain("\n");
  expect(warnings[0]?.detail).toContain("Repair:");
  expect(warnings[0]?.detail).toContain("GH_TOKEN");

  const report = await doctor(
    ROOT,
    stubBun,
    { environment: { AGENT: "1", NO_COLOR: "1" } },
    { seam, slug: templateSlug },
  );
  expect(report.ready).toBe(true);
  const doctorWarning = report.results.find(
    (item) => item.check === "repo-settings",
  );
  expect(doctorWarning?.status).toBe("WARN");
  expect(doctorWarning?.detail).not.toContain("HTTP 0");
  expect(doctorWarning?.detail).not.toContain("\n");
  expect(doctorWarning?.detail).toContain("Repair:");
  expect(doctorWarning?.detail).toContain("GH_TOKEN");
});
