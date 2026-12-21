import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { NamesCheckResult } from "../../../scripts/check-names.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  check,
  givenStagedAndAgainst,
  namesCheckFixture,
  put,
  unknownPathLine,
} from "./names-check-fixture.ts";

const { plainWordsRepository } = namesCheckFixture();

function repositoryWith(files: readonly string[] = []): string {
  const root = plainWordsRepository();
  put(
    root,
    publicSurfaceFile,
    JSON.stringify({
      exports: ["src/*.ts"],
      consumedExports: [],
      importers: [],
      contentPaths: ["wiki/**/*.md"],
    }),
  );
  for (const file of files) put(root, file, "export {};\n");
  git(root, "add", "--", publicSurfaceFile, ...files);
  git(root, "commit", "--quiet", "-m", "content paths");
  return root;
}

function refused(lines: readonly string[]): NamesCheckResult {
  return { code: 1, stderr: lines.map((line) => `${line}\n`).join("") };
}

function linkNote(root: string, note: string): void {
  mkdirSync(join(root, "wiki"), { recursive: true });
  symlinkSync("../src/apply.ts", join(root, note));
}

function toolCall(root: string, tool: string, input: object) {
  const call = JSON.stringify({
    tool_name: tool,
    cwd: root,
    tool_input: input,
  });
  return () => Promise.resolve(call);
}

const fenderNote = refused([
  unknownPathLine("wiki", "wiki"),
  unknownPathLine("wiki/fender.md", "fender"),
]);

test(
  "a folder named like a note that holds code is judged when given as a path",
  async () => {
    const root = repositoryWith();
    put(root, "wiki/gizmo.md/apply.ts", "export {};\n");
    expect(await check(root, ["wiki/gizmo.md"])).toEqual(
      refused([
        unknownPathLine("wiki", "wiki"),
        unknownPathLine("wiki/gizmo.md", "gizmo"),
        unknownPathLine("wiki/gizmo.md", "md"),
      ]),
    );
  },
  processWatchdog(1),
);

test(
  "a symbolic link named like a note is judged in every mode",
  async () => {
    const root = repositoryWith(["src/apply.ts"]);
    linkNote(root, "wiki/fender.md");
    git(root, "add", "--", "wiki/fender.md");
    expect(await givenStagedAndAgainst(root, "wiki/fender.md")).toEqual([
      fenderNote,
      fenderNote,
      fenderNote,
    ]);
  },
  processWatchdog(3),
);

test(
  "an executable file named like a note is judged in every mode",
  async () => {
    const root = repositoryWith();
    put(root, "wiki/fender.md", "#!/bin/sh\n");
    chmodSync(join(root, "wiki/fender.md"), 0o755);
    git(root, "add", "--", "wiki/fender.md");
    expect(await givenStagedAndAgainst(root, "wiki/fender.md")).toEqual([
      fenderNote,
      fenderNote,
      fenderNote,
    ]);
  },
  processWatchdog(3),
);

test(
  "a note that becomes a symbolic link is judged in --staged and --against",
  async () => {
    const root = repositoryWith(["src/apply.ts", "wiki/fender.md"]);
    git(root, "rm", "--quiet", "--", "wiki/fender.md");
    linkNote(root, "wiki/fender.md");
    git(root, "add", "--", "wiki/fender.md");
    expect([
      await check(root, ["--staged"]),
      await check(root, ["--against", "HEAD"]),
    ]).toEqual([fenderNote, fenderNote]);
  },
  processWatchdog(2),
);

test(
  "a submodule named like a note is judged in every mode",
  async () => {
    const other = repositoryWith(["src/apply.ts"]);
    const root = repositoryWith();
    git(
      root,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "--quiet",
      other,
      "wiki/gizmo.md",
    );
    const gizmo = [
      unknownPathLine("wiki", "wiki"),
      unknownPathLine("wiki/gizmo.md", "gizmo"),
    ];
    const withModules = refused([
      unknownPathLine(".gitmodules", "gitmodules"),
      ...gizmo,
    ]);
    expect(await givenStagedAndAgainst(root, "wiki/gizmo.md")).toEqual([
      refused([...gizmo, unknownPathLine("wiki/gizmo.md", "md")]),
      withModules,
      withModules,
    ]);
  },
  processWatchdog(3),
);

test(
  "a staged submodule move to another commit passes, since a submodule holds no prose of this repository",
  async () => {
    const other = repositoryWith(["src/apply.ts"]);
    const root = repositoryWith();
    const recordCommit = (commit: string) =>
      git(
        root,
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${commit},src/apply.md`,
      );
    recordCommit(git(other, "rev-parse", "HEAD~1"));
    git(root, "commit", "--quiet", "-m", "add the submodule");
    recordCommit(git(other, "rev-parse", "HEAD"));
    expect(await check(root, ["--staged"])).toEqual({ code: 0, stderr: "" });
  },
  processWatchdog(1),
);

const otherCase = refused([
  unknownPathLine("Wiki", "wiki"),
  unknownPathLine("Wiki/fender", "fender"),
]);

test(
  "a tool call that writes code under a content folder spelt in another case judges the folders above it",
  async () => {
    const root = repositoryWith();
    put(root, "wiki/fender/jazz.md", "# A note\n");
    mkdirSync(join(root, "Wiki/fender"), { recursive: true });
    expect(
      await check(
        root,
        ["--tool-call"],
        toolCall(root, "Write", {
          file_path: join(root, "Wiki/fender/apply.ts"),
        }),
      ),
    ).toEqual(otherCase);
  },
  processWatchdog(1),
);

test(
  "a tool call that moves a note spelt in another case out of its content folder keeps no rename exemption",
  async () => {
    const root = repositoryWith(["wiki/fender/jazz.md"]);
    const patch = [
      "*** Begin Patch",
      "*** Update File: Wiki/fender/jazz.md",
      "*** Move to: src/fender/jazz.md",
      "*** End Patch",
    ].join("\n");
    expect(
      await check(
        root,
        ["--tool-call"],
        toolCall(root, "apply_patch", { command: patch }),
      ),
    ).toEqual(
      refused([
        unknownPathLine("src/fender", "fender"),
        unknownPathLine("src/fender/jazz.md", "jazz"),
      ]),
    );
  },
  processWatchdog(1),
);
