import { expect, test } from "bun:test";
import { baseFetchRefusal } from "../../../generated-repository/scripts/refusal-entry.ts";

test("baseFetchRefusal names the check and one Repair that fetches the base, offers BASE and reruns that check", () => {
  expect(baseFetchRefusal("check:changesets")).toEqual({
    check: "check:changesets",
    repair:
      "fetch the base with git fetch origin main, or pass BASE=<commit> that this clone holds, then run bun run check:changesets again from the repository root.",
  });
});
