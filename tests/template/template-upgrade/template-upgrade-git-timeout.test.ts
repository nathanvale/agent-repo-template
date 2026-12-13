import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../../src/template-upgrade/template-upgrade.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, initRepository } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import { writeCustomGit } from "../../support/template-upgrade-recover-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

const SHELL_SPECIAL_CHARACTERS = [
  " ",
  "\t",
  "\n",
  "'",
  '"',
  "$",
  "`",
  "\\",
  "*",
  "?",
  ";",
  "&",
  "|",
  "<",
  ">",
  "(",
  ")",
  "#",
  "~",
  "!",
  "{",
  "}",
  "[",
  "]",
  "é",
];

function shellWords(command: string): string[] {
  const run = Bun.spawnSync(["sh", "-c", `printf '%s\\0' ${command}`], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(run.exitCode, new TextDecoder().decode(run.stderr)).toBe(0);
  return new TextDecoder().decode(run.stdout).split("\0").slice(0, -1);
}

test(
  "a git timeout prints a command a shell splits back into the same arguments",
  async () => {
    const repository = join(
      folder("git-timeout-"),
      `repository${SHELL_SPECIAL_CHARACTERS.map((character) => `-${character}`).join("")}`,
    );
    initRepository(repository);
    commitIn(repository, "initial", { "README.md": "demo\n" });
    const hangingGit = writeCustomGit(
      folder,
      "git-hang-",
      (realGit) => `#!/bin/sh
case "$*" in
  *"rev-parse --verify HEAD^{commit}"*) exec sleep 15 ;;
esac
exec ${JSON.stringify(realGit)} "$@"
`,
    );
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const exit = await main(["plan", "--repository", repository, "--json"], {
      templateRoot: ROOT,
      env: hangingGit.env,
    });

    expect({ exit, stdout: stdout() }).toEqual({ exit: 2, stdout: "" });
    const { error } = JSON.parse(stderr()) as {
      readonly error: { readonly code: string; readonly message: string };
    };
    expect(error.code, error.message).toBe("repository_head_missing");
    const printed =
      /: (?<command>git -C .+) did not finish within 10000 ms$/s.exec(
        error.message,
      )?.groups?.command;
    expect(printed, error.message).toBeDefined();
    expect(shellWords(printed ?? "")).toEqual([
      "git",
      "-C",
      realpathSync(repository),
      "rev-parse",
      "--verify",
      "HEAD^{commit}",
    ]);
  },
  processWatchdog(4),
);
