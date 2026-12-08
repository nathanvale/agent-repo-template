import type { FlakyTest, TestCaseRun } from "./report.ts";

export type TestKey = {
  readonly package: string;
  readonly file: string;
  readonly name: string;
};

export type ObservedTest = TestKey & {
  readonly passed: number;
  readonly failed: number;
};

export type Ratchet = {
  readonly stillFlaky: readonly FlakyTest[];
  readonly fresh: readonly TestKey[];
  readonly healed: readonly FlakyTest[];
};

function keyText(key: TestKey): string {
  return JSON.stringify([key.package, key.file, key.name]);
}

function byKey(a: TestKey, b: TestKey): number {
  const left = keyText(a);
  const right = keyText(b);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function testWords(key: TestKey): string {
  return `${key.package} ${key.file} > ${key.name}`;
}

export function observedTests(
  packageName: string,
  runs: readonly TestCaseRun[],
): ObservedTest[] {
  const counts = new Map<string, ObservedTest>();
  for (const run of runs) {
    if (run.outcome === "skipped") continue;
    const key = { package: packageName, file: run.file, name: run.name };
    const seen = counts.get(keyText(key)) ?? { ...key, passed: 0, failed: 0 };
    counts.set(keyText(key), {
      ...seen,
      passed: seen.passed + (run.outcome === "passed" ? 1 : 0),
      failed: seen.failed + (run.outcome === "failed" ? 1 : 0),
    });
  }
  return [...counts.values()].toSorted(byKey);
}

export function disagreeing(observed: readonly ObservedTest[]): TestKey[] {
  return observed
    .filter((test) => test.passed > 0 && test.failed > 0)
    .map(({ package: owner, file, name }) => ({ package: owner, file, name }));
}

export function alwaysFailing(observed: readonly ObservedTest[]): TestKey[] {
  return observed
    .filter((test) => test.passed === 0 && test.failed > 0)
    .map(({ package: owner, file, name }) => ({ package: owner, file, name }));
}

export function ratchet(
  recorded: readonly FlakyTest[],
  flaky: readonly TestKey[],
  checkedPackages: readonly string[],
): Ratchet {
  const flakyKeys = new Set(flaky.map(keyText));
  const recordedKeys = new Set(recorded.map(keyText));
  const checked = recorded.filter((test) =>
    checkedPackages.includes(test.package),
  );
  return {
    stillFlaky: checked
      .filter((test) => flakyKeys.has(keyText(test)))
      .toSorted(byKey),
    fresh: flaky.filter((test) => !recordedKeys.has(keyText(test))),
    healed: checked
      .filter((test) => !flakyKeys.has(keyText(test)))
      .toSorted(byKey),
  };
}

export function recordedAfter(
  recorded: readonly FlakyTest[],
  change: Ratchet,
  reason: string,
): FlakyTest[] {
  const healedKeys = new Set(change.healed.map(keyText));
  return [
    ...recorded.filter((test) => !healedKeys.has(keyText(test))),
    ...change.fresh.map((test) => ({ ...test, reason })),
  ].toSorted(byKey);
}

export function flakyTestsText(tests: readonly FlakyTest[]): string {
  const rows = tests.map(({ package: owner, file, name, reason }) => ({
    package: owner,
    file,
    name,
    reason,
  }));
  return `${JSON.stringify({ tests: rows }, null, 2)}\n`;
}
