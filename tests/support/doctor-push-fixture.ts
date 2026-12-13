import { chmodSync, copyFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type CheckResult,
  type DoctorReport,
  doctor,
} from "../../src/doctor/doctor.ts";
import { write } from "./fixture-files.ts";
import { bunPin } from "./bun-pin.ts";
import { gitEnv } from "./git-fixture.ts";

const repository = join(import.meta.dir, "../..");

export function readyProject(folder: (prefix: string) => string): string {
  const root = folder("doctor-push-");
  copyFileSync(
    join(repository, "kernel-pin.json"),
    join(root, "kernel-pin.json"),
  );
  copyFileSync(join(repository, "mise.toml"), join(root, "mise.toml"));
  copyFileSync(join(repository, "mise.lock"), join(root, "mise.lock"));
  write(root, "package.json", JSON.stringify(bunPin(Bun.version)));
  write(
    root,
    "node_modules/typescript-eslint/package.json",
    '{"name":"typescript-eslint","main":"index.js"}',
  );
  write(
    root,
    "node_modules/typescript-eslint/index.js",
    "module.exports = {};",
  );
  write(
    root,
    "node_modules/typescript/package.json",
    '{"name":"typescript","version":"6.0.2","main":"index.js"}',
  );
  write(
    root,
    "node_modules/typescript/index.js",
    'module.exports = { version: "6.0.2" };',
  );
  write(
    root,
    "node_modules/@typescript/native/package.json",
    '{"version":"7.1.1-rc"}',
  );
  write(
    root,
    "node_modules/fallow-type-aware/package.json",
    '{"name":"fallow-type-aware","version":"3.43.2"}',
  );
  write(
    root,
    "node_modules/fallow-type-aware/node_modules/typescript/package.json",
    '{"version":"7.0.2"}',
  );
  write(root, "node_modules/.bin/tsc", "#!/bin/sh\necho 'Version 7.1.1-rc'\n");
  chmodSync(join(root, "node_modules/.bin/tsc"), 0o755);
  write(
    root,
    "node_modules/.bin/fallow",
    '#!/bin/sh\necho \'{"status":"pass","checks":[]}\'\n',
  );
  chmodSync(join(root, "node_modules/.bin/fallow"), 0o755);
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(
    join(repository, "node_modules/agent-cli-kernel"),
    join(root, "node_modules/agent-cli-kernel"),
  );
  return root;
}

export function pushCheck(results: readonly CheckResult[]): CheckResult {
  const found = results.find((result) => result.check === "push");
  if (found === undefined) throw new Error("doctor report has no push check.");
  return found;
}

export async function runDoctor(
  root: string,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<DoctorReport> {
  const overrides: Readonly<Record<string, string>> = {
    ...gitEnv,
    ...extraEnv,
  };
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return await doctor(root);
  } finally {
    for (const [key, previous] of saved)
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
  }
}
