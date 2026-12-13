import { expect, test } from "bun:test";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  applyNoCheckJsonArgs,
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

interface UpgradeNoticeJson {
  readonly repositoryHeadNotice?: string;
}

function behindNotice(repository: string, commits: string): string {
  return `Warning: repository HEAD is ${commits} behind its upstream, and the upgrade reads committed HEAD. Repair: run git -C ${repository} pull, then rerun.`;
}

test(
  "plan and apply warn when the repository HEAD is behind its upstream, and only then",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const upstream = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "behind-upstream-demo",
    );
    const repository = folder("behind-upstream-clone-");
    git(upstream, "clone", "--quiet", upstream, repository);
    commitIn(upstream, "ahead one", { "docs/ahead-one.md": "one\n" });
    commitIn(upstream, "ahead two", { "docs/ahead-two.md": "two\n" });
    git(repository, "fetch", "--quiet");

    const runtime = { templateRoot: templateClone, env: templateUpgradeEnv() };
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const runUpgrade = (argv: readonly string[]) =>
      invokeTemplateUpgradeMain(stdout, stderr, argv, runtime);
    const jsonNotice = async (argv: readonly string[]) => {
      const run = await runUpgrade(argv);
      expect(run.exitCode, `${run.stderr}${run.stdout}`).toBe(0);
      return (JSON.parse(run.stdout) as UpgradeNoticeJson).repositoryHeadNotice;
    };
    const planJson = (root: string) =>
      jsonNotice(["plan", "--repository", root, "--to", baseCommit, "--json"]);
    const twoBehind = behindNotice(repository, "2 commits");

    const planText = await runUpgrade([
      "plan",
      "--repository",
      repository,
      "--to",
      baseCommit,
    ]);
    expect(planText.exitCode, `${planText.stderr}${planText.stdout}`).toBe(0);
    expect(planText.stdout.split("\n")).toContain(twoBehind);
    expect(await planJson(repository)).toBe(twoBehind);
    expect(await jsonNotice(applyNoCheckJsonArgs(repository, baseCommit))).toBe(
      twoBehind,
    );

    expect(await planJson(upstream), "no upstream").toBeUndefined();
    git(repository, "merge", "--quiet", "--ff-only", "@{upstream}");
    expect(await planJson(repository), "up to date").toBeUndefined();
    commitIn(upstream, "ahead three", { "docs/ahead-three.md": "three\n" });
    git(repository, "fetch", "--quiet");
    expect(await planJson(repository), "one behind").toBe(
      behindNotice(repository, "1 commit"),
    );
  },
  processWatchdog(6),
);
