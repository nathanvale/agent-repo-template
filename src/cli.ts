import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cliName = "bun-typescript-template";
const root = join(import.meta.dir, "..");
const installRepair = "bun install --frozen-lockfile";

async function loadKernel() {
  if (!existsSync(join(root, "node_modules", "agent-cli-kernel")))
    return undefined;
  const [
    kernel,
    diagnostics,
    stateModule,
    programs,
    causes,
    doctorCommands,
    pinCommands,
    front,
    repoSettingsApply,
    pending,
    stopHook,
    flakyRecord,
    stateHome,
  ] = await Promise.all([
    import("agent-cli-kernel"),
    import("agent-cli-kernel/addons/diagnostics"),
    import("agent-cli-kernel/addons/state"),
    import("agent-cli-kernel/addons/programs"),
    import("./shared/causes.ts"),
    import("./doctor/command.ts"),
    import("./pin/command.ts"),
    import("./front-door-commands.ts"),
    import("./repository-settings/apply-command.ts"),
    import("./pending/command.ts"),
    import("./stop-hook/command.ts"),
    import("./flaky-tests/command.ts"),
    import("./shared/state-home.ts"),
  ]);
  return {
    kernel,
    diagnostics,
    stateModule,
    programs,
    causes,
    doctorCommands,
    pinCommands,
    front,
    repoSettingsApply,
    pending,
    stopHook,
    flakyRecord,
    stateHome,
  };
}

export async function runFrontDoor(argv: readonly string[]): Promise<void> {
  const loaded = await loadKernel();
  if (loaded === undefined) {
    process.stderr.write(
      `${cliName}: node_modules/agent-cli-kernel is missing. Repair: ${installRepair}.\n`,
    );
    process.exitCode = 1;
    return;
  }

  const {
    kernel: { contractFor, runProcess },
    diagnostics: { diagnosticsAddon },
    stateModule: { stateAddon },
    programs: { programsAddon },
    front: { frontDoorCommands, frontDoorPaths },
    causes: { cliCauses },
    doctorCommands: { doctorCommand },
    pinCommands: { pinMoveCommand, pinPlanCommand, pinVerifyCommand },
    repoSettingsApply: { repoSettingsApplyCommand },
    pending: { pendingCommand },
    stopHook: { stopHookCommand },
    flakyRecord: { flakyTestsRecordCommand },
    stateHome: { frontDoorStateRoot, pendingIdentity },
  } = loaded;

  const home = frontDoorStateRoot(process.env);
  const state = stateAddon({
    root: home ?? join(tmpdir(), "bun-typescript-template-no-state-home"),
    report: pendingIdentity,
  });

  const contract = contractFor({
    cli: cliName,
    commands: [
      doctorCommand(root),
      pinVerifyCommand(root),
      pinPlanCommand(root),
      pinMoveCommand(root, state, home),
      repoSettingsApplyCommand(state),
      pendingCommand(state, home),
      stopHookCommand(state, home, frontDoorPaths.parse),
      flakyTestsRecordCommand(state, home, frontDoorPaths.parse),
      ...frontDoorCommands(state, home),
    ] as const,
    causes: cliCauses,
    state: state.descriptor,
    installedAddons: ["diagnostics", "programs", "state"],
  });

  frontDoorPaths.bind(contract.boundary.path);

  await runProcess(contract, {
    emergencyRecord: state.emergencyRecord,
    addons: {
      programs: programsAddon(),
      diagnostics: diagnosticsAddon({
        cli: cliName,
        environment: process.env,
        argv,
      }),
    },
  })(argv);
}

if (import.meta.main) await runFrontDoor(process.argv.slice(2));
