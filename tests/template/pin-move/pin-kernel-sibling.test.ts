import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  kernelPinFile,
  readKernelPin,
  siblingKernelPath,
} from "../../../src/pin/pin.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { spawnBounded } from "../../support/process.ts";

const pin = readKernelPin(ROOT);
const folder = ownedFolders();
const pinText = readFileSync(join(ROOT, kernelPinFile), "utf8");

function mainCheckoutIn(parent: string): string {
  const main = join(parent, "template");
  initRepository(main);
  commitIn(main, "the kernel pin", { [kernelPinFile]: pinText });
  return main;
}

function linkedWorktree(main: string, at: string): string {
  git(main, "worktree", "add", "--quiet", "--detach", at);
  return at;
}

describe("The default kernel repository of the pin commands", () => {
  test("is the clone beside a plain checkout", () => {
    const parent = folder("pin-kernel-sibling-");
    const main = mainCheckoutIn(parent);
    expect(siblingKernelPath(main, pin)).toBe(join(parent, pin.repository));
  });

  test("is the clone beside a plain checkout reached through a link, spelled through that link", () => {
    const main = mainCheckoutIn(folder("pin-kernel-sibling-"));
    const linked = join(folder("pin-kernel-sibling-link-"), "linked");
    symlinkSync(main, linked);
    expect(siblingKernelPath(linked, pin)).toBe(
      join(dirname(linked), pin.repository),
    );
  });

  test("from a linked worktree inside the repository's .worktrees folder, is the clone beside the main checkout", () => {
    const parent = folder("pin-kernel-sibling-");
    const main = mainCheckoutIn(parent);
    const worktree = linkedWorktree(main, join(main, ".worktrees", "x"));
    expect(siblingKernelPath(worktree, pin)).toBe(join(parent, pin.repository));
  });

  test("from a linked worktree outside the repository, is the clone beside the main checkout", () => {
    const parent = folder("pin-kernel-sibling-");
    const main = mainCheckoutIn(parent);
    const elsewhere = folder("pin-kernel-sibling-worktree-");
    const worktree = linkedWorktree(main, join(elsewhere, "replay"));
    expect(siblingKernelPath(worktree, pin)).toBe(join(parent, pin.repository));
  });

  test("beside a folder git does not hold, is the clone beside that folder", () => {
    const parent = folder("pin-kernel-sibling-");
    const root = join(parent, "template");
    mkdirSync(root);
    writeFileSync(join(root, kernelPinFile), pinText);
    expect(siblingKernelPath(root, pin)).toBe(join(parent, pin.repository));
  });

  test("when git keeps the checkout's objects in a folder not named .git, is the clone beside the checkout", () => {
    const parent = folder("pin-kernel-sibling-");
    const store = join(folder("pin-kernel-sibling-store-"), "store");
    const root = join(parent, "template");
    mkdirSync(root);
    git(
      root,
      "init",
      "--quiet",
      "--initial-branch=main",
      `--separate-git-dir=${store}`,
    );
    expect(siblingKernelPath(root, pin)).toBe(join(parent, pin.repository));
  });

  test("lets pin report, run with --root at a linked worktree and no --kernel, read the clone beside the main checkout", async () => {
    const parent = folder("pin-kernel-sibling-");
    const main = mainCheckoutIn(parent);
    const worktree = linkedWorktree(main, join(main, ".worktrees", "x"));
    const kernel = join(parent, pin.repository);
    initRepository(kernel);
    const from = commitIn(kernel, "first", { "README.md": "first\n" }).sha;
    const to = commitIn(kernel, "second", { "README.md": "second\n" }).sha;
    const ran = await spawnBounded(
      [
        process.execPath,
        join(ROOT, "src/cli.ts"),
        "pin",
        "report",
        from,
        to,
        "--root",
        worktree,
        "--json",
      ],
      {
        cwd: worktree,
        env: {
          ...inherited(),
          ...gitEnv,
          XDG_STATE_HOME: folder("pin-kernel-sibling-state-"),
        },
      },
    );
    const body: unknown = JSON.parse(ran.stdout);
    const result: unknown = Reflect.get(Object(body), "result");
    expect({ exit: ran.exit, result }).toMatchObject({
      exit: 0,
      result: {
        commandIdentity: "bun-typescript-template.pin.report",
        causeCode: "SUCCESS_UNCHANGED",
        outcome: "success",
        data: { from, to, added: [], changed: ["README.md"], removed: [] },
      },
    });
  });
});
