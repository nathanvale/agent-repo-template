import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  applyNoCheckJsonArgs,
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  commitTemplateLintChange,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

for (const form of ["absolute home", "home-relative"]) {
  test(
    `source packet upgrade rewrites ${form} stamp without conflicts`,
    async () => {
      const { templateClone, baseCommit: headCommit } =
        cloneTemplateAtHead(folder);
      const baseCommit =
        form === "absolute home"
          ? git(templateClone, "rev-parse", "da45bb7")
          : headCommit;
      const targetCommit = commitTemplateLintChange(templateClone);
      const repo = await bootstrapGeneratedRepository(
        folder,
        templateClone,
        baseCommit,
        "packet-upgrade",
      );
      const home = join(folder("packet-home-"), "private-account");
      const packet =
        form === "absolute home"
          ? join(home, "packets/x.md")
          : "~/packets/x.md";
      const files = ["README.md", "AGENTS.md", ".template.json"];
      commitIn(
        repo,
        "record source packet",
        Object.fromEntries(
          files.map((path) => [
            path,
            readFileSync(join(repo, path), "utf8").replaceAll(
              "/abs/packets/e2e-demo",
              packet,
            ),
          ]),
        ),
      );
      const ownerReadme = `${readFileSync(join(repo, "README.md"), "utf8")}\nRepository-owned instructions.\n`;
      commitIn(repo, "keep repository README instructions", {
        "README.md": ownerReadme,
      });
      const stdout = captureStream(process.stdout);
      const stderr = captureStream(process.stderr);
      const result = await invokeTemplateUpgradeMain(
        stdout,
        stderr,
        applyNoCheckJsonArgs(repo, targetCommit),
        {
          templateRoot: templateClone,
          env: { ...templateUpgradeEnv(), HOME: home },
        },
      );
      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
        exitCode: 0,
        stderr: "",
      });
      const branch = `template-upgrade/${baseCommit.slice(0, 7)}-${targetCommit.slice(0, 7)}`;
      expect(JSON.parse(result.stdout)).toMatchObject({
        status: "applied",
        branch,
      });
      for (const path of files) {
        const text = gitOutput(repo, "show", `${branch}:${path}`);
        expect(text).toContain("~/packets/x.md");
        expect(text).not.toContain(home);
        expect(text).not.toContain("<<<<<<<");
      }
      expect(gitOutput(repo, "show", `${branch}:README.md`)).toBe(
        ownerReadme.replaceAll(packet, "~/packets/x.md"),
      );
    },
    processWatchdog(4),
  );
}
