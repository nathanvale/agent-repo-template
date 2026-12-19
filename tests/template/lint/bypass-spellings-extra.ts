import { templateSourceFile } from "../../support/template-lint.ts";
import type { BypassRow } from "./bypass-spellings.ts";

const configGap = (ruleId: string) => ({
  knownGap: {
    sample: `{ files: ["src/**"], rules: { "${ruleId}": "off" } }`,
    owner:
      "tests/template/lint/bypass-spelling-coverage.test.ts config-exemption audit",
  },
});

export const extraRuleBypassRows: readonly BypassRow[] = [
  {
    ruleId: "repository/no-swallowed-catch",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        notApplicable:
          "Promise.prototype.catch requires a Promise receiver; destructuring catch detaches this and throws a TypeError at runtime",
      },
      bracketAccess: {
        samples: ['export const run = () => work()["catch"](() => {});'],
      },
      templateLiteralKey: {
        samples: ["export const run = () => work()[`catch`](() => {});"],
      },
      globalPrefix: {
        samples: [
          "export const run = () => globalThis.Promise.reject(1).catch(() => {});",
        ],
      },
      aliasByAssignment: {
        samples: [
          "const noop = () => {};\nexport const run = () => work().catch(noop);",
          "function noop() {}\nexport const run = () => work().catch(noop);",
        ],
      },
      importAlias: {
        notApplicable:
          "try/catch and Promise.prototype.catch are language syntax and built-in prototype methods, not module imports",
      },
      defaultOrNamespaceImport: {
        notApplicable:
          "try/catch and Promise.prototype.catch are language syntax and built-in prototype methods, not module imports",
      },
      dynamicImport: {
        samples: [
          'export const run = () => import("node:fs").catch(() => {});',
        ],
      },
      multiLineCall: {
        samples: [
          "export const run = () =>\n  work()\n    .catch(\n      () => {},\n    );",
        ],
      },
      optionalChaining: {
        samples: [
          "export const run = (p?: Promise<void>) => p?.catch(() => {});",
        ],
      },
      configExemption: configGap("repository/no-swallowed-catch"),
    },
  },
  {
    ruleId: "repository/git-spawn-environment",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        samples: [
          'const { spawnSync } = Bun;\nspawnSync(["git", "status"]);',
          'const { env } = process;\nBun.spawnSync(["git", "status"], { env });',
        ],
      },
      bracketAccess: {
        samples: [
          'Bun["spawnSync"](["git", "status"]);',
          'Bun.spawnSync(["git", "status"], { env: process["env"] });',
          'Bun.spawnSync(["git", "status"], { "env": process.env });',
        ],
      },
      templateLiteralKey: {
        samples: [
          'Bun[`spawnSync`](["git", "status"]);',
          'Bun.spawnSync(["git", "status"], { env: process[`env`] });',
          'Bun.spawnSync(["git", "status"], { [`env`]: process.env });',
        ],
      },
      globalPrefix: {
        samples: [
          'globalThis.Bun.spawnSync(["git", "status"]);',
          'global.Bun.spawnSync(["git", "status"]);',
          'Bun.spawnSync(["git", "status"], { env: globalThis.process.env });',
          'Bun.spawnSync(["git", "status"], { env: global.process.env });',
        ],
      },
      aliasByAssignment: {
        samples: [
          'const b = Bun;\nb.spawnSync(["git", "status"]);',
          'const p = process;\nBun.spawnSync(["git", "status"], { env: p.env });',
          'function pass(env: NodeJS.ProcessEnv) { return { ...env, ...gitHardening }; }\nBun.spawnSync(["git", "status"], { env: pass(process.env), timeout: 1 });',
        ],
      },
      importAlias: {
        samples: [
          'import { spawnSync as run } from "bun";\nrun(["git", "status"]);',
          'import { runProcess as rp } from "./process-runner.ts";\nrp(["git", "status"], root, process.env, 5_000);',
          'import { startChild as sc } from "./process-runner.ts";\nsc(["git", "status"], { env: process.env });',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import * as bun from "bun";\nbun.spawnSync(["git", "status"]);',
          'import * as runner from "./process-runner.ts";\nrunner.runProcess(["git", "status"], root, process.env, 5_000);',
          'import p from "node:process";\nBun.spawnSync(["git", "status"], { env: p.env });',
        ],
      },
      dynamicImport: {
        samples: [
          'const { spawnSync } = await import("bun");\nspawnSync(["git", "status"]);',
        ],
      },
      multiLineCall: {
        samples: [
          'Bun.spawnSync(\n  ["git", "status"],\n  {\n    env: process.env,\n  },\n);',
        ],
      },
      optionalChaining: {
        samples: ['Bun?.spawnSync(["git", "status"]);'],
      },
      configExemption: configGap("repository/git-spawn-environment"),
    },
  },
  {
    ruleId: "repository/git-spawn-safety",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        samples: [
          'const { spawnSync } = Bun;\nspawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
        ],
      },
      bracketAccess: {
        samples: [
          'Bun["spawnSync"](["git", "status"], { env: gitEnvironment(process.env) });',
          'Bun.spawnSync(["git", "status"], { "env": withoutGitLocation(process.env), "timeout": 5_000 });',
        ],
      },
      templateLiteralKey: {
        samples: [
          'Bun[`spawnSync`](["git", "status"], { env: gitEnvironment(process.env) });',
          'Bun.spawnSync(["git", "status"], { env: { [`GIT_OPTIONAL_LOCKS`]: "1", [`GIT_NO_LAZY_FETCH`]: "1" }, timeout: 5_000 });',
        ],
      },
      globalPrefix: {
        samples: [
          'globalThis.Bun.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
          'global.Bun.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
        ],
      },
      aliasByAssignment: {
        samples: [
          'const b = Bun;\nb.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
          'Bun.spawnSync(["git", "status"], { env: Object.fromEntries(Object.entries(gitEnvironment(process.env)).filter(() => false)), timeout: 5_000 });',
        ],
      },
      importAlias: {
        samples: [
          'import { spawnSync as run } from "bun";\nrun(["git", "status"], { env: gitEnvironment(process.env) });',
          'import { runProcess as rp } from "./process-runner.ts";\nrp(["git", "status"], root, process.env, 5_000);',
          'import { startChild as sc } from "./process-runner.ts";\nsc(["git", "status"], { env: gitEnvironment(process.env) });',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import * as bun from "bun";\nbun.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
          'import * as runner from "./process-runner.ts";\nrunner.runProcess(["git", "status"], root, process.env, 5_000);',
        ],
      },
      dynamicImport: {
        samples: [
          'const { spawnSync } = await import("bun");\nspawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
        ],
      },
      multiLineCall: {
        samples: [
          'Bun.spawnSync(\n  ["git", "status"],\n  {\n    env: gitEnvironment(process.env),\n  },\n);',
        ],
      },
      optionalChaining: {
        samples: [
          'Bun?.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
        ],
      },
      configExemption: configGap("repository/git-spawn-safety"),
    },
  },
  {
    ruleId: "repository/no-lossy-text-encoding",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        samples: [
          'import * as fs from "node:fs";\nconst { readFileSync: r } = fs;\nexport const f = (p: string) => r(p, "utf8");',
        ],
      },
      bracketAccess: {
        samples: [
          'import * as fs from "node:fs";\nexport const f = (p: string) => fs["readFileSync"](p, "utf8");',
          'import { readFileSync } from "node:fs";\nexport const f = (p: string) => readFileSync(p, { "encoding": "utf8" });',
        ],
      },
      templateLiteralKey: {
        samples: [
          'import * as fs from "node:fs";\nexport const f = (p: string) => fs[`readFileSync`](p, `utf8`);',
          'import { readFileSync } from "node:fs";\nexport const f = (p: string) => readFileSync(p, { [`encoding`]: `utf-8` });',
        ],
      },
      globalPrefix: {
        samples: [
          'export const f = (b: Buffer) => globalThis.Buffer.from(b).toString("utf8");',
        ],
      },
      aliasByAssignment: {
        samples: [
          'import { readFileSync } from "node:fs";\nconst r = readFileSync;\nconst enc = "utf8";\nexport const f = (p: string) => r(p, enc);',
        ],
      },
      importAlias: {
        samples: [
          'import { readFileSync as r } from "node:fs";\nexport const f = (p: string) => r(p, "utf8");',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import fs from "node:fs";\nexport const f = (p: string) => fs.readFileSync(p, "utf8");',
          'import * as fs from "node:fs";\nexport const f = (p: string) => fs.readFileSync(p, "utf8");',
        ],
      },
      dynamicImport: {
        samples: [
          'const { readFileSync: r } = await import("node:fs");\nexport const f = (p: string) => r(p, "utf8");',
        ],
      },
      multiLineCall: {
        samples: [
          'import { readFileSync } from "node:fs";\nexport const f = (p: string) =>\n  readFileSync(\n    p,\n    "utf8",\n  );',
        ],
      },
      optionalChaining: {
        samples: ['export const f = (b?: Buffer) => b?.toString("utf8");'],
      },
      configExemption: configGap("repository/no-lossy-text-encoding"),
    },
  },
  {
    ruleId: "repository/decoder-owner",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        samples: [
          "const { TextDecoder: TD } = globalThis;\nexport const d = new TD();",
        ],
      },
      bracketAccess: {
        samples: ['export const d = new globalThis["TextDecoder"]();'],
      },
      templateLiteralKey: {
        samples: ["export const d = new globalThis[`TextDecoder`]();"],
      },
      globalPrefix: {
        samples: [
          "export const d = new globalThis.TextDecoder();",
          "export const d = new global.TextDecoder();",
        ],
      },
      aliasByAssignment: {
        samples: ["const TD = TextDecoder;\nexport const d = new TD();"],
      },
      importAlias: {
        samples: [
          'import { TextDecoder as TD } from "node:util";\nexport const d = new TD();',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import util from "node:util";\nexport const d = new util.TextDecoder();',
          'import * as util from "node:util";\nexport const d = new util.TextDecoder();',
        ],
      },
      dynamicImport: {
        samples: [
          'const { TextDecoder: TD } = await import("node:util");\nexport const d = new TD();',
        ],
      },
      multiLineCall: {
        samples: ['export const d = new TextDecoder(\n  "utf-8",\n);'],
      },
      optionalChaining: {
        notApplicable:
          "JavaScript forbids optional chaining inside a new expression (new globalThis?.TextDecoder() is a syntax error)",
      },
      configExemption: configGap("repository/decoder-owner"),
    },
  },
  {
    ruleId: "repository/no-whole-body-text",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        notApplicable:
          "Body.prototype.text and Body.prototype.json require a Body or BunFile receiver; destructuring detaches this and throws a TypeError",
      },
      bracketAccess: {
        samples: ['export const read = (r: Response) => r["text"]();'],
      },
      templateLiteralKey: {
        samples: ["export const read = (r: Response) => r[`json`]();"],
      },
      globalPrefix: {
        samples: [
          "export const read = (p: string) => globalThis.Bun.file(p).text();",
        ],
      },
      aliasByAssignment: {
        samples: [
          "export const read = (p: string) => { const f = Bun.file(p); return f.text(); };",
        ],
      },
      importAlias: {
        samples: [
          'import { file as open } from "bun";\nexport const read = (p: string) => open(p).text();',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import * as bun from "bun";\nexport const read = (p: string) => bun.file(p).text();',
        ],
      },
      dynamicImport: {
        samples: [
          'export const read = async (p: string) => (await import("bun")).file(p).text();',
        ],
      },
      multiLineCall: {
        samples: ["export const read = (r: Response) =>\n  r\n    .text();"],
      },
      optionalChaining: {
        samples: [
          "export const read = (r: Response | undefined) => r?.text();",
        ],
      },
      configExemption: configGap("repository/no-whole-body-text"),
    },
  },
  {
    ruleId: "repository/no-lossy-buffer-text",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        notApplicable:
          "Buffer.prototype.toString requires a Buffer receiver; destructuring detaches this and throws a TypeError",
      },
      bracketAccess: {
        samples: ['export const read = (b: Buffer) => b["toString"]();'],
      },
      templateLiteralKey: {
        samples: ["export const read = (b: Uint8Array) => b[`toString`]();"],
      },
      globalPrefix: {
        samples: [
          "export const read = () => globalThis.Buffer.alloc(0).toString();",
        ],
      },
      aliasByAssignment: {
        samples: [
          "export const read = (b: Buffer) => { const copy = b; return copy.toString(); };",
        ],
      },
      importAlias: {
        samples: [
          'import { Buffer as Buf } from "node:buffer";\nexport const read = () => Buf.alloc(0).toString();',
        ],
      },
      defaultOrNamespaceImport: {
        samples: [
          'import * as buf from "node:buffer";\nexport const read = () => buf.Buffer.alloc(0).toString();',
        ],
      },
      dynamicImport: {
        samples: [
          'export const read = async () => (await import("node:buffer")).Buffer.alloc(0).toString();',
        ],
      },
      multiLineCall: {
        samples: ["export const read = (b: Buffer) =>\n  b\n    .toString();"],
      },
      optionalChaining: {
        samples: [
          "export const read = (b: Buffer | undefined) => b?.toString();",
        ],
      },
      configExemption: configGap("repository/no-lossy-buffer-text"),
    },
  },
  {
    ruleId: "repository/git-path-list-owner",
    filePath: templateSourceFile,
    cells: {
      destructuring: {
        samples: ['const [flag] = ["ls-files"];\nexport const x = flag;'],
      },
      bracketAccess: {
        samples: ['export const x = ["ls-files"][0];'],
      },
      templateLiteralKey: {
        samples: ["export const x = [`ls-files`];"],
      },
      globalPrefix: {
        samples: ['export const x = globalThis.Array.of("ls-tree");'],
      },
      aliasByAssignment: {
        samples: ['const flag = "ls-files";\nexport const x = [flag];'],
      },
      importAlias: {
        notApplicable:
          "git path-list subcommands and flags are string arguments passed to git, not module imports",
      },
      defaultOrNamespaceImport: {
        notApplicable:
          "git path-list subcommands and flags are string arguments passed to git, not module imports",
      },
      dynamicImport: {
        notApplicable:
          "git path-list subcommands and flags are string arguments passed to git, not dynamic module imports",
      },
      multiLineCall: {
        samples: ['export const x = [\n  "diff",\n  "--name-only",\n];'],
      },
      optionalChaining: {
        samples: [
          'export const f = (git?: (...args: string[]) => string) => git?.("ls-files");',
        ],
      },
      configExemption: configGap("repository/git-path-list-owner"),
    },
  },
];
