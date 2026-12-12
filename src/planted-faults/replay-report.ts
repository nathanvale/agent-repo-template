import type { Fault } from "./records.ts";
import { quoted, replantRepair } from "./patch.ts";
import { stepLimitVariable } from "./step-limit.ts";
import type { Verdict } from "./verdict.ts";

export type Report = { readonly kind: Verdict["kind"]; readonly text: string };

export function formatReport(
  fault: Fault,
  verdict: Verdict,
  seconds: number,
  limitMilliseconds: number,
): string {
  const took = `in ${seconds.toFixed(1)} s`;
  const shown = `bun test ./${fault.testFile} -t ${quoted(fault.title)}`;
  const done = `Done when bun run fault-replay ${fault.id} passes.`;
  switch (verdict.kind) {
    case "KILLED":
      return `KILLED ${fault.id} ${took}. Failed: ${verdict.failing.join(" | ")}\n`;
    case "SURVIVED":
      return [
        `SURVIVED ${fault.id} ${took}. ${shown} passed with ${fault.patch} applied, so no test catches this planted fault.`,
        `Repair: change ${fault.testFile} so that test fails with the patch applied. ${done}`,
        "",
      ].join("\n");
    case "STALE":
      return [
        `STALE ${fault.id} ${took}. ${fault.patch} no longer applies at this head.`,
        verdict.output.replace(/\n?$/, ""),
        replantRepair(fault),
        "",
      ].join("\n");
    case "BROKEN":
      return [
        `BROKEN ${fault.id} ${took}. ${shown} ${verdict.cause}`,
        verdict.output.replace(/\n?$/, ""),
        `Repair: make that test pass without the patch, and fail by its own check with it, not by a timeout or a test file that does not load. ${done}`,
        "",
      ].join("\n");
    case "TIMEOUT":
      return [
        `TIMEOUT ${fault.id} ${took}. ${verdict.step} did not finish within ${limitMilliseconds / 1000} s, so the planted fault has no verdict.`,
        `Repair: run that step by hand to see where it hangs, or raise ${stepLimitVariable}. ${done}`,
        "",
      ].join("\n");
  }
}

export function replayOutput(
  reports: readonly Report[],
  trailing: readonly string[],
): string {
  const kills = reports.flatMap(({ kind, text }) =>
    kind === "KILLED" ? [text] : [],
  );
  const failed = reports.flatMap(({ kind, text }) => {
    if (kind === "KILLED") return [];
    const cut = text.indexOf("\n") + 1;
    return [{ headline: text.slice(0, cut), detail: text.slice(cut) }];
  });
  if (failed.length === 0) return [...kills, ...trailing].join("");
  return [
    ...trailing,
    ...failed.map(({ headline }) => headline),
    ...kills,
    ...failed.map(({ detail }) => detail),
  ].join("");
}
