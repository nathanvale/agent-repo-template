import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, gitFixture } from "./support/git-fixture.ts";

test("gitFixture commits as the fixture identity, with maintenance.auto false and gc.auto 0, with no git identity from the caller", () => {
  const root = gitFixture("git-fixture-");
  try {
    writeFileSync(join(root, "note.txt"), "ok\n");
    git(root, "add", "--", "note.txt");
    git(root, "commit", "--quiet", "-m", "initial");
    expect({
      identity: git(root, "log", "-1", "--format=%an <%ae> %cn <%ce>"),
      maintenanceAuto: git(root, "config", "--get", "maintenance.auto"),
      gcAuto: git(root, "config", "--get", "gc.auto"),
    }).toEqual({
      identity:
        "Fixture <fixture@example.invalid> Fixture <fixture@example.invalid>",
      maintenanceAuto: "false",
      gcAuto: "0",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
