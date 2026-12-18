import { expect, test } from "bun:test";
import {
  entryRefusalOf,
  refusalDocsUrl,
} from "../../../generated-repository/scripts/refusal-entry.ts";

test("entryRefusalOf names a branch check and one Repair that fetches the base, offers BASE and reruns that check", () => {
  expect(entryRefusalOf("check:changesets")).toEqual({
    check: "check:changesets",
    repair:
      "fetch the base with git fetch origin main, or pass BASE=<commit> that this clone holds, then run bun run check:changesets again from the repository root.",
    docs: refusalDocsUrl({ page: "check-changesets" }),
  });
});
