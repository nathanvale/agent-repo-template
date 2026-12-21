import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileFixtureSeam } from "../../../src/repository-settings/fixture-file-seam.ts";
import { createFixtureSeam } from "../../../src/repository-settings/github-fixture-seam.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  githubDefault,
  labelSlug,
  matchingState,
} from "../../support/label-fixtures.ts";
import { thrownBy } from "../names-check/names-check-fixture.ts";

const folder = ownedFolders();
const collection = `repos/${labelSlug.repositoryOwner}/${labelSlug.name}/labels`;

function fixtureWith(labels: unknown): string {
  const path = join(folder("label-fixtures-"), "fixture.json");
  writeFileSync(path, JSON.stringify({ repository: {}, labels }));
  return path;
}

test.each([
  ["no name", { color: "d73a4a" }],
  ["a blank name", { name: " ", color: "d73a4a" }],
  ["no color", { name: "bug" }],
  ["a color with #", { name: "bug", color: "#d73a4a" }],
  [
    "a description that is not text",
    { name: "bug", color: "d73a4a", description: 5 },
  ],
  ["no fields, only text", "bug"],
])("a fixture file refuses a label with %s, naming it", (_case, label) => {
  const path = fixtureWith([githubDefault, label]);
  expect(thrownBy(() => fileFixtureSeam(path))).toBe(
    `Fixture file ${path} has a malformed labels[1]. Repair: write it as { "name", "color", "description" } with a non-empty name, six hexadecimal digits without "#" for color, and a string or null description.`,
  );
});

test("a fixture file refuses labels that are not an array", () => {
  const path = fixtureWith({ bug: "d73a4a" });
  expect(thrownBy(() => fileFixtureSeam(path))).toBe(
    `Fixture file ${path} has labels that are not an array. Repair: write labels as an array of label objects in ${path}.`,
  );
});

test("a fixture file reads a label with no description as null, and writes a valid new one", async () => {
  const path = fixtureWith([{ name: "bug", color: "D73A4A" }]);
  const seam = fileFixtureSeam(path);
  expect(await seam.request("GET", collection)).toEqual({
    status: 200,
    body: [{ name: "bug", color: "D73A4A", description: null }],
  });
  await seam.request("POST", collection, {
    name: "docs",
    color: "0075ca",
    description: "",
  });
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
    labels: [{ name: "bug" }, { name: "docs", color: "0075ca" }],
  });
});

test.each([
  ["name", "blank", { name: " ", color: "d73a4a" }],
  ["name", "missing", { color: "d73a4a" }],
  ["color", "a word", { name: "new", color: "red" }],
  ["color", "written with #", { name: "new", color: "#d73a4a" }],
])(
  "the GitHub fixture answers 422 for a created label whose %s is %s",
  async (field, _case, payload) => {
    const state = matchingState([githubDefault]);
    expect(
      await createFixtureSeam(state).request("POST", collection, payload),
    ).toMatchObject({
      status: 422,
      message: `Validation Failed: label ${field} is invalid`,
    });
    expect(state.labels).toEqual([githubDefault]);
  },
);

test.each([
  ["name", { new_name: "" }],
  ["color", { color: "red" }],
])(
  "the GitHub fixture answers 422 for a changed label whose %s is invalid",
  async (field, payload) => {
    const state = matchingState([githubDefault]);
    const seam = createFixtureSeam(state);
    const item = `${collection}/${githubDefault.name}`;
    expect(await seam.request("PATCH", item, payload)).toMatchObject({
      status: 422,
      message: `Validation Failed: label ${field} is invalid`,
    });
    expect(state.labels).toEqual([githubDefault]);
    expect(
      await seam.request("PATCH", item, { description: "Changed" }),
    ).toMatchObject({ status: 200, body: { description: "Changed" } });
  },
);
