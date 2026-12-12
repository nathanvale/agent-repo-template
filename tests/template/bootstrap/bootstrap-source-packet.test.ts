import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
  listFiles,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

for (const form of ["absolute home", "home-relative", "outside home", "URL"]) {
  test(
    `source packet ${form} records portable text in every generated file`,
    async () => {
      const root = temporaryRoot();
      const home = join(root, "private-account");
      const destination = join(root, "packet-example");
      const outside = `${home}-other/packets/x.md`;
      const url = "https://example.test/packets/x.md";
      const packet = new Map([
        ["absolute home", join(home, "packets/x.md")],
        ["home-relative", "~/packets/x.md"],
        ["outside home", outside],
        ["URL", url],
      ]).get(form);
      const expected =
        form === "outside home"
          ? outside
          : form === "URL"
            ? url
            : "~/packets/x.md";
      const result = await invokeIn(ROOT, { ...process.env, HOME: home }, [
        "--destination",
        destination,
        "--source-packet",
        packet ?? "",
        "--json",
      ]);
      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
        exitCode: 0,
        stderr: "",
      });
      expect(JSON.parse(result.stdout)).toMatchObject({
        sourcePacket: expected,
      });
      for (const path of ["README.md", "AGENTS.md", ".template.json"]) {
        expect(await readFile(join(destination, path), "utf8")).toContain(
          expected,
        );
      }
      if (form === "absolute home" || form === "home-relative") {
        for (const path of await listFiles(destination)) {
          if (!(await stat(join(destination, path))).isFile()) continue;
          expect({
            path,
            containsHome: (await readFile(join(destination, path))).includes(
              Buffer.from(home),
            ),
          }).toEqual({ path, containsHome: false });
        }
      }
    },
    processWatchdog(1),
  );
}

for (const packet of [
  "packets/x.md",
  "private coordination notes",
  "~/packets/`x.md",
  "~/packets/\nx.md",
  "~/packets/\rx.md",
]) {
  test(
    `source packet refuses unsafe or relative text ${JSON.stringify(packet)}`,
    async () => {
      const destination = join(temporaryRoot(), "refused-packet");
      const result = await invokeIn(ROOT, process.env, [
        "--destination",
        destination,
        "--source-packet",
        packet,
        "--json",
      ]);
      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(2);
      expect(JSON.parse(result.stderr)).toMatchObject({
        status: "refused",
        error: { code: "invalid_source_packet" },
      });
      expect(existsSync(destination)).toBe(false);
    },
    processWatchdog(1),
  );
}
