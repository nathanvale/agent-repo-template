import { expect, test } from "bun:test";
import { join } from "node:path";
import { commitsScript } from "../../support/check-commits-fixture.ts";

test("the commits script passes an entrypoint with a space or an apostrophe as one argument", () => {
  const entry = join("template clone's", "src", "cli.ts");
  const ran = Bun.spawnSync([
    "sh",
    "-c",
    `bun() { printf '%s|' "$@"; }; ${commitsScript(entry)}`,
  ]);
  expect(ran.stdout.toString()).toBe(`${entry}|commits|check|`);
});
