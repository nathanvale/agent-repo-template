import { templateSourceFile } from "../../support/template-lint.ts";
import type { BypassRow } from "./bypass-spellings.ts";

const testFile = "tests/template/doctor/doctor.test.ts";

const configGap = (ruleId: string) => ({
  knownGap: {
    sample: `{ files: ["src/**"], rules: { "${ruleId}": "off" } }`,
    owner:
      "tests/template/lint/bypass-spelling-coverage.test.ts config-exemption audit",
  },
});

export const primaryRuleBypassRows: readonly BypassRow[] = [
  {
    ruleId: "repository/require-to-throw-message",
    filePath: testFile,
    cells: {
      destructuring: {
        notApplicable:
          "expect() returns a fresh matcher object whose toThrow methods are bound to the assertion receiver, not destructured from an imported module",
      },
      bracketAccess: {
        samples: [
          'expect(fn)["toThrow"]();',
          'expect(fn)["toThrowError"]("");',
          'await expect(work)["rejects"]["toThrow"]();',
        ],
      },
      templateLiteralKey: {
        samples: ["expect(fn)[`toThrow`]();"],
      },
      globalPrefix: {
        notApplicable:
          "expect is imported from bun:test rather than read from globalThis or global",
      },
      aliasByAssignment: {
        samples: ["const matcher = expect(fn);\nmatcher.toThrow();"],
      },
      importAlias: {
        samples: [
          'import { expect as check } from "bun:test";\ncheck(fn).toThrow();',
        ],
      },
      defaultOrNamespaceImport: {
        samples: ['import * as bt from "bun:test";\nbt.expect(fn).toThrow();'],
      },
      dynamicImport: {
        samples: [
          'const { expect: check } = await import("bun:test");\ncheck(fn).toThrow();',
        ],
      },
      multiLineCall: {
        samples: ["expect(\n  fn,\n)\n  .toThrow();"],
      },
      optionalChaining: {
        samples: ["expect(fn)?.toThrow();"],
      },
      configExemption: configGap("repository/require-to-throw-message"),
    },
  },
  {
    ruleId: "repository/tests-use-test-folder",
    filePath: testFile,
    cells: {
      destructuring: {
        samples: [
          'import * as os from "node:os";\nconst { tmpdir: td } = os;\ntd();',
        ],
      },
      bracketAccess: {
        samples: [
          'import os from "os";\nos["tmpdir"]();',
          'import fsp from "node:fs/promises";\nawait fsp["mkdtemp"]("x");',
        ],
      },
      templateLiteralKey: {
        samples: ['import os from "node:os";\nos[`tmpdir`]();'],
      },
      globalPrefix: {
        notApplicable:
          "tmpdir and mkdtemp live on node:os and node:fs modules, not on globalThis or global",
      },
      aliasByAssignment: {
        samples: [
          'import * as os from "node:os";\nconst td = os.tmpdir;\ntd();',
        ],
      },
      importAlias: {
        samples: [
          'import { tmpdir as td2 } from "node:os";\ntd2();',
          'import { mkdtempSync as make } from "fs";\nmake("x");',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import os from "node:os";\nos.tmpdir();',
          'import * as fs from "node:fs";\nfs.mkdtempSync("x");',
        ],
      },
      dynamicImport: {
        samples: [
          'const { mkdtemp: make } = await import("fs/promises");\nawait make("x");',
        ],
      },
      multiLineCall: {
        samples: ['import { tmpdir } from "node:os";\ntmpdir(\n);'],
      },
      optionalChaining: {
        samples: ['import * as os from "node:os";\nos?.tmpdir();'],
      },
      configExemption: configGap("repository/tests-use-test-folder"),
    },
  },
  {
    ruleId: "repository/tests-no-sleep",
    filePath: testFile,
    cells: {
      destructuring: {
        samples: [
          "const { sleep } = Bun;\nawait sleep(5);",
          "const { Bun: { sleep } } = globalThis;\nawait sleep(5);",
        ],
      },
      bracketAccess: {
        samples: ['await Bun["sleep"](5);'],
      },
      templateLiteralKey: {
        samples: ["await Bun[`sleep`](5);"],
      },
      globalPrefix: {
        samples: [
          "await globalThis.Bun.sleep(5);",
          "await global.Bun.sleep(5);",
          "await new Promise((r) => globalThis.setTimeout(r, 5));",
          "await new Promise((r) => global.setTimeout(r, 5));",
        ],
      },
      aliasByAssignment: {
        samples: [
          "const g = globalThis;\nconst t = g.setTimeout;\nconst u = t;\nawait new Promise((r) => u(r, 5));",
        ],
      },
      importAlias: {
        samples: [
          'import { setTimeout as st } from "node:timers";\nawait new Promise((r) => st(r, 5));',
          'import { setTimeout as delay } from "node:timers/promises";\nawait delay(5);',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import timers from "node:timers/promises";\nawait timers.setTimeout(5);',
          'import * as tp from "timers/promises";\nawait tp.setTimeout(5);',
        ],
      },
      dynamicImport: {
        samples: [
          'const { setTimeout: s } = await import("node:timers/promises");\nawait s(5);',
        ],
      },
      multiLineCall: {
        samples: ["await Bun.sleep(\n  5,\n);"],
      },
      optionalChaining: {
        samples: ["await Bun?.sleep(5);"],
      },
      configExemption: configGap("repository/tests-no-sleep"),
    },
  },
  {
    ruleId: "repository/no-in-operator",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        knownGap: {
          sample:
            'const { has } = Reflect;\nexport const f = (v: object) => has(v, "toString");',
          owner:
            "follow-up: trace destructured Reflect.has in config/payload-rules.mjs",
        },
      },
      bracketAccess: {
        samples: [
          'export const has = (v: object) => Reflect["has"](v, "payload");',
        ],
      },
      templateLiteralKey: {
        samples: [
          'export const has = (v: object) => Reflect[`has`](v, "toString");',
        ],
      },
      globalPrefix: {
        knownGap: {
          sample:
            'export const has = (v: object) => globalThis.Reflect.has(v, "payload");',
          owner:
            "follow-up: trace globalThis.Reflect.has via value-origin in config/payload-rules.mjs",
        },
      },
      aliasByAssignment: {
        knownGap: {
          sample:
            'const r = Reflect;\nexport const has = (v: object) => r.has(v, "payload");',
          owner: "follow-up: trace aliased Reflect in config/payload-rules.mjs",
        },
      },
      importAlias: {
        notApplicable:
          "the in operator, for...in, and global Reflect are language built-ins rather than module imports",
      },
      defaultOrNamespaceImport: {
        notApplicable:
          "the in operator, for...in, and global Reflect are language built-ins rather than module imports",
      },
      dynamicImport: {
        notApplicable:
          "the in operator, for...in, and global Reflect are language built-ins rather than dynamically imported modules",
      },
      multiLineCall: {
        samples: [
          'export const has = (v: object) =>\n  Reflect.has(\n    v,\n    "payload",\n  );',
        ],
      },
      optionalChaining: {
        samples: [
          'export const has = (v: object) => Reflect?.has(v, "payload");',
        ],
      },
      configExemption: configGap("repository/no-in-operator"),
    },
  },
  {
    ruleId: "repository/no-host-path-literal",
    filePath: testFile,
    cells: {
      destructuring: {
        samples: [
          'const { dir } = { dir: "/Users/someone/project" };\nvoid dir;',
        ],
      },
      bracketAccess: {
        samples: [
          'const map = { "/tmp/scratch": 1 };\nvoid map["/tmp/scratch"];',
        ],
      },
      templateLiteralKey: {
        samples: ["const folder = (name: string) => `/private/tmp/${name}`;"],
      },
      globalPrefix: {
        notApplicable:
          "the rule matches string and template literals naming host filesystem roots, not global property lookups",
      },
      aliasByAssignment: {
        samples: ['const home = "/Users/someone/project";\nvoid home;'],
      },
      importAlias: {
        notApplicable:
          "host path literals are string or template expressions rather than named module bindings",
      },
      defaultOrNamespaceImport: {
        notApplicable:
          "host path literals are string or template expressions rather than module namespace bindings",
      },
      dynamicImport: {
        samples: ['await import("/tmp/plugin.ts");'],
      },
      multiLineCall: {
        samples: ["const raw = String.raw`/tmp/\nscratch`;\nvoid raw;"],
      },
      optionalChaining: {
        samples: ['const out = obj?.open("/Users/someone/file");\nvoid out;'],
      },
      configExemption: configGap("repository/no-host-path-literal"),
    },
  },
  {
    ruleId: "repository/scripts-are-glue",
    filePath: "scripts/planted-bypass.mjs",
    syntaxOnly: true,
    cells: {
      destructuring: {
        samples: ["const { exit } = process;\nexit(1);\n"],
      },
      bracketAccess: {
        samples: ['process["exit"](1);\n', 'process["exitCode"] = 1;\n'],
      },
      templateLiteralKey: {
        samples: ["process[`exit`](1);\n", "process[`exitCode`] = 1;\n"],
      },
      globalPrefix: {
        samples: [
          "globalThis.process.exit(1);\n",
          "globalThis.process.exitCode = 1;\n",
          "global.process.exit(1);\n",
          "global.process.exitCode = 1;\n",
        ],
      },
      aliasByAssignment: {
        samples: [
          "const p = process;\np.exit(1);\n",
          "const p = process;\np.exitCode = 1;\n",
        ],
      },
      importAlias: {
        samples: [
          'import { exit as quit } from "node:process";\nquit(1);\n',
          'import { default as p } from "node:process";\np.exit(1);\n',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import p from "node:process";\np.exit(1);\n',
          'import * as p from "node:process";\np.exitCode = 1;\n',
        ],
      },
      dynamicImport: {
        samples: ['const { exit } = await import("node:process");\nexit(1);\n'],
      },
      multiLineCall: {
        samples: ["process.exit(\n  1,\n);\n"],
      },
      optionalChaining: {
        samples: ["process?.exit(1);\n"],
      },
      configExemption: configGap("repository/scripts-are-glue"),
    },
  },
];

export const coreRuleBypassRows: readonly BypassRow[] = [
  {
    ruleId: "preserve-caught-error",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        knownGap: {
          sample:
            'try { work(); } catch (error) { const { Error: E } = globalThis; throw new E("x"); }',
          owner:
            "ticket #518 (core ESLint preserve-caught-error does not trace destructured Error constructors)",
        },
      },
      bracketAccess: {
        knownGap: {
          sample:
            'try { work(); } catch (error) { throw new globalThis["Error"]("x"); }',
          owner:
            "ticket #518 (core ESLint preserve-caught-error only inspects static Error constructor names)",
        },
      },
      templateLiteralKey: {
        knownGap: {
          sample:
            'try { work(); } catch (error) { throw new globalThis[`Error`]("x"); }',
          owner:
            "ticket #518 (core ESLint preserve-caught-error only inspects static Error constructor names)",
        },
      },
      globalPrefix: {
        knownGap: {
          sample:
            'try { work(); } catch (error) { throw new globalThis.Error("x"); }',
          owner:
            "ticket #518 (core ESLint preserve-caught-error does not unwrap globalThis.Error)",
        },
      },
      aliasByAssignment: {
        knownGap: {
          sample:
            'try { work(); } catch (error) { const E = Error; throw new E("x"); }',
          owner:
            "ticket #518 (core ESLint preserve-caught-error does not trace aliased constructors)",
        },
      },
      importAlias: {
        knownGap: {
          sample:
            'import { CliError as E } from "../shared/cli-error.ts";\ntry { work(); } catch (error) { throw new E("c", "m", "r", 1, false); }',
          owner:
            "ticket #518 (core ESLint preserve-caught-error matches configured class name literally)",
        },
      },
      defaultOrNamespaceImport: {
        knownGap: {
          sample:
            'import * as mod from "../shared/cli-error.ts";\ntry { work(); } catch (error) { throw new mod.CliError("c", "m", "r", 1, false); }',
          owner:
            "ticket #518 (core ESLint preserve-caught-error matches bare identifier callees)",
        },
      },
      dynamicImport: {
        knownGap: {
          sample:
            'const { CliError: E } = await import("../shared/cli-error.ts");\ntry { work(); } catch (error) { throw new E("c", "m", "r", 1, false); }',
          owner:
            "ticket #518 (core ESLint preserve-caught-error matches bare identifier callees)",
        },
      },
      multiLineCall: {
        samples: [
          'try {\n  work();\n} catch (error) {\n  throw new Error(\n    "x",\n  );\n}',
        ],
      },
      optionalChaining: {
        notApplicable:
          "JavaScript forbids optional chaining inside a new expression (new Foo?.() is a syntax error)",
      },
      configExemption: configGap("preserve-caught-error"),
    },
  },
  {
    ruleId: "@typescript-eslint/consistent-type-assertions",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        samples: [
          "export const f = (v: unknown) => { const { a } = v as { a: number }; return a; };",
        ],
      },
      bracketAccess: {
        samples: [
          'export const f = (v: Record<string, unknown>) => v["a"] as string;',
        ],
      },
      templateLiteralKey: {
        samples: [
          "export const f = (v: Record<string, unknown>) => v[`a`] as string;",
        ],
      },
      globalPrefix: {
        samples: [
          "export const f = () => globalThis as Record<string, unknown>;",
        ],
      },
      aliasByAssignment: {
        knownGap: {
          sample:
            "export function isRecord(value: unknown): value is Record<string, unknown> { return true; }",
          owner: "parse with a schema",
        },
      },
      importAlias: {
        samples: [
          'import type { Stats as S } from "node:fs";\nexport const f = (v: unknown) => v as S;',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import type * as fs from "node:fs";\nexport const f = (v: unknown) => v as fs.Stats;',
        ],
      },
      dynamicImport: {
        samples: [
          'export const f = async () => (await import("node:fs")) as Record<string, unknown>;',
        ],
      },
      multiLineCall: {
        samples: ["export const f = (v: unknown) =>\n  v as\n    string;"],
      },
      optionalChaining: {
        samples: ["export const f = (v?: { a: unknown }) => v?.a as string;"],
      },
      configExemption: configGap(
        "@typescript-eslint/consistent-type-assertions",
      ),
    },
  },
];
