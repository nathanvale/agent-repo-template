import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  extractDiagnostics,
  pullDiagnostics,
} from "../../support/language-server.ts";

const repository = resolve(import.meta.dir, "../../..");
const boundMilliseconds = 5_000;
const folder = ownedFolders();

test("pinned TypeScript language server reports a planted type error for an unsaved buffer within the bound", async () => {
  const started = performance.now();
  const diagnostics = await pullDiagnostics({
    root: repository,
    relativePath: "src/language-server-probe.ts",
    text: 'const count: number = "not-a-number";\nexport { count };\n',
    boundMilliseconds,
  });
  const elapsed = performance.now() - started;

  expect(elapsed).toBeLessThan(boundMilliseconds);
  expect(diagnostics.length).toBeGreaterThan(0);
  expect(
    diagnostics.some(
      (diagnostic) => diagnostic.code === 2322 && diagnostic.line === 0,
    ),
  ).toBe(true);
});

test("pinned TypeScript language server returns an empty diagnostics list for a clean unsaved buffer", async () => {
  const diagnostics = await pullDiagnostics({
    root: repository,
    relativePath: "src/language-server-probe.ts",
    text: "const count: number = 42;\nexport { count };\n",
    boundMilliseconds,
  });

  expect(diagnostics).toEqual([]);
});

test("a failing language server flag reports the fallback Repair", async () => {
  let caught: unknown;
  try {
    await pullDiagnostics({
      root: repository,
      relativePath: "src/language-server-probe.ts",
      text: "export const ok = 1;\n",
      args: ["--not-a-real-lsp-flag", "--stdio"],
      boundMilliseconds,
    });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  const message = caught instanceof Error ? caught.message : "";
  expect(message).toContain("Repair:");
  expect(message).toContain("bun check --no-script");
  expect(message).toContain("bun run check");
});

test("an invalid pull-diagnostics item fails with the fallback Repair", () => {
  let caught: unknown;
  try {
    extractDiagnostics({ items: [{ message: 123 }] });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  const message = caught instanceof Error ? caught.message : "";
  expect(message).toContain("Repair:");
  expect(message).toContain("bun check --no-script");
  expect(message).toContain("bun run check");
});

test("a missing tsc binary fails with the fallback Repair", async () => {
  let caught: unknown;
  try {
    await pullDiagnostics({
      root: folder("language-server-missing-tsc-"),
      relativePath: "src/language-server-probe.ts",
      text: "export const ok = 1;\n",
      boundMilliseconds,
    });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  const message = caught instanceof Error ? caught.message : "";
  expect(message).toContain("Repair:");
  expect(message).toContain("bun check --no-script");
  expect(message).toContain("bun run check");
});
