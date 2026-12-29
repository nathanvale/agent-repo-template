import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { linkInstalledPackages } from "../../../generated-repository/scripts/fallow-installed-packages.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const shop = "packages/shop/node_modules";

function linked(place: (root: string, outside: string) => void) {
  const base = realpathSync(folder("installed-packages-"));
  const root = join(base, "root");
  const tree = join(base, "tree");
  const outside = join(base, "outside");
  mkdirSync(tree);
  mkdirSync(join(root, shop), { recursive: true });
  write(root, "packages/words/index.ts", "export const word = 1;\n");
  write(outside, "sib/index.js", "");
  place(root, outside);
  linkInstalledPackages(root, tree, shop);
  const target = (name: string) => readlinkSync(join(tree, shop, name));
  return { root, tree, outside, target };
}

test("a package installed as a real folder is linked, not copied, whatever it holds", () => {
  const { root, target } = linked((root) => {
    write(root, `${shop}/plain/index.js`, "");
    write(root, `${shop}/@scope/inner/index.js`, "");
    Bun.spawnSync(["mkfifo", join(root, shop, "plain/pipe")]);
  });
  expect(target("plain")).toBe(join(root, shop, "plain"));
  expect(target("@scope/inner")).toBe(join(root, shop, "@scope/inner"));
});

test.each([
  ["relative", () => "../../words"],
  ["absolute", (root: string) => join(root, "packages/words")],
])(
  "a workspace package linked by %s path reaches the staged files",
  (_, to) => {
    const { tree, target } = linked((root) => {
      symlinkSync(to(root), join(root, shop, "words"));
    });
    expect(target("words")).toBe(join(tree, "packages/words"));
  },
);

test("links into a package store or out of the repository keep their real target", () => {
  const { root, outside, target } = linked((root) => {
    write(root, "node_modules/.bun/far@1/node_modules/far/index.js", "");
    write(root, `${shop}/.bun/own@1/node_modules/own/index.js`, "");
    const from = join(root, shop);
    symlinkSync(
      "../../../node_modules/.bun/far@1/node_modules/far",
      join(from, "far"),
    );
    symlinkSync(".bun/own@1/node_modules/own", join(from, "own"));
    symlinkSync("../../../../outside/sib", join(from, "sib"));
  });
  expect(target("far")).toBe(
    join(root, "node_modules/.bun/far@1/node_modules/far"),
  );
  expect(target("own")).toBe(join(root, shop, ".bun/own@1/node_modules/own"));
  expect(target("sib")).toBe(join(outside, "sib"));
});

test("a broken link is left out, and a staged node_modules is left as it is", () => {
  const { root, tree } = linked((root) => {
    symlinkSync("../missing", join(root, shop, "gone"));
  });
  expect(existsSync(join(tree, shop))).toBe(true);
  expect(existsSync(join(tree, shop, "gone"))).toBe(false);
  write(root, `${shop}/late/index.js`, "");
  linkInstalledPackages(root, tree, shop);
  expect(existsSync(join(tree, shop, "late"))).toBe(false);
});
