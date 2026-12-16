import { writeScriptedBun } from "./template-upgrade-fixture.ts";

export function noInstallEnv(folder: (prefix: string) => string) {
  return writeScriptedBun(
    folder,
    "no-install-bun-",
    `#!/bin/sh
if [ "$1" = "install" ]; then exit 0; fi
exec ${JSON.stringify(process.execPath)} "$@"
`,
  ).env;
}
