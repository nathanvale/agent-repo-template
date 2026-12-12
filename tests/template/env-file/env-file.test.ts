import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const marker = "ENV_FILE_MARKER";
const rerun = "rerun: bun run test:area env-file";

const shippedBunfigs: readonly string[] = [
  "bunfig.toml",
  ...new Bun.Glob("generated-repository/**/bunfig.toml").scanSync({
    cwd: repository,
  }),
]
  .filter((path) => !path.includes("node_modules/"))
  .toSorted();

const startScripts: readonly string[] = [
  "generated-repository/settings/package.json",
  "generated-repository/overlay/package.json",
];

const showMarker = `console.log(process.env.${marker} ?? "absent");\n`;

function keysBeforeSectionsWithPreloadFiles(bunfig: string): string {
  return bunfig.split(/^\[/mu)[0] ?? "";
}

function fixture(bunfig: string | undefined): string {
  const root = folder("env-file-");
  write(root, ".env", `${marker}=loaded\n`);
  write(root, "show.ts", showMarker);
  write(
    root,
    "marker.test.ts",
    `import { test } from "bun:test";\ntest("marker", () => { console.error("marker:" + (process.env.${marker} ?? "absent")); });\n`,
  );
  write(
    root,
    "package.json",
    JSON.stringify({ name: "env-file-fixture", private: true }),
  );
  write(
    root,
    "child.test.ts",
    `import { test } from "bun:test";\ntest("child", () => { const child = Bun.spawnSync([process.execPath, "show.ts"], { env: { PATH: process.env.PATH ?? "" }, stdout: "pipe", stderr: "pipe" }); console.error("child:" + child.stdout.toString().trim()); });\n`,
  );
  if (bunfig !== undefined) write(root, "bunfig.toml", bunfig);
  return root;
}

function markerEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && name !== marker) env[name] = value;
  return env;
}

function bun(root: string, args: readonly string[]): string {
  const ran = Bun.spawnSync([process.execPath, ...args], {
    cwd: root,
    env: markerEnvironment(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = `${ran.stdout.toString()}${ran.stderr.toString()}`;
  if (ran.exitCode !== 0)
    throw new Error(
      `bun ${args.join(" ")} in ${root} exited ${ran.exitCode}:\n${output}\n${rerun}`,
    );
  return output;
}

function seenByRun(root: string, args: readonly string[]): string {
  return /^(?:loaded|absent)$/mu.exec(bun(root, args))?.[0] ?? "no marker line";
}

function seenByChild(root: string): string {
  return (
    /child:(\w+)/u.exec(bun(root, ["test", "./child.test.ts"]))?.[1] ??
    "no child line"
  );
}

function seenByTest(root: string, args: readonly string[]): string {
  return /marker:(\w+)/u.exec(bun(root, args))?.[1] ?? "no marker line";
}

describe("an env file in the working folder", () => {
  test("the template ships a bunfig.toml in the root and in each generated repository layout", () => {
    expect(shippedBunfigs).toContain("bunfig.toml");
    expect(shippedBunfigs).toContain(
      "generated-repository/settings/bunfig.toml",
    );
    expect(shippedBunfigs).toContain(
      "generated-repository/overlay/bunfig.toml",
    );
  });

  test("bun run and bun test read it when no bunfig.toml says otherwise, so the control is live", () => {
    const root = fixture(undefined);
    expect(seenByRun(root, ["run", "show.ts"])).toBe("loaded");
    expect(seenByTest(root, ["test", "./marker.test.ts"])).toBe("loaded");
    expect(seenByChild(root)).toBe("loaded");
  }, 30_000);

  for (const path of shippedBunfigs)
    describe(path, () => {
      const bunfig = keysBeforeSectionsWithPreloadFiles(
        readFileSync(join(repository, path), "utf8"),
      );

      test("bun run does not read it, and --env-file still does", () => {
        const root = fixture(bunfig);
        expect(
          seenByRun(root, ["run", "show.ts"]),
          `${path} needs top-level env = false; ${rerun}`,
        ).toBe("absent");
        expect(seenByRun(root, ["--env-file=.env", "run", "show.ts"])).toBe(
          "loaded",
        );
      }, 30_000);

      test("bun test does not read it, and --env-file still does", () => {
        const root = fixture(bunfig);
        expect(
          seenByTest(root, ["test", "./marker.test.ts"]),
          `${path} needs top-level env = false; ${rerun}`,
        ).toBe("absent");
        expect(
          seenByTest(root, ["test", "./marker.test.ts", "--env-file=.env"]),
        ).toBe("loaded");
      }, 30_000);

      test("a child bun that a test starts with only PATH does not read it", () => {
        expect(
          seenByChild(fixture(bunfig)),
          `${path} needs top-level env = false; ${rerun}`,
        ).toBe("absent");
      }, 30_000);
    });

  for (const path of startScripts)
    test(`the start script in ${path} does not read it, even with no bunfig.toml`, () => {
      const manifest: unknown = JSON.parse(
        readFileSync(join(repository, path), "utf8"),
      );
      const start = String(
        Reflect.get(Object(Reflect.get(Object(manifest), "scripts")), "start"),
      );
      const entry = /\S+\/cli\.ts/u.exec(start)?.[0] ?? "src/cli.ts";
      const root = fixture(undefined);
      write(root, entry, showMarker);
      write(
        root,
        "package.json",
        JSON.stringify({
          name: "env-file-fixture",
          private: true,
          scripts: { start },
        }),
      );
      expect(
        seenByRun(root, ["run", "start"]),
        `${path} start needs --no-env-file; ${rerun}`,
      ).toBe("absent");
    }, 30_000);
});
