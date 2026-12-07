import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctor, formatDoctorReport } from "./doctor.ts";
import { homeOption, lintTimingOption } from "./command-words.ts";

const cliName = "bun-typescript-template";
const doctorIdentity = `${cliName}.doctor` as const;
const root = join(import.meta.dir, "..");
const installRepair = "bun install --frozen-lockfile";

const noInput = {
  arguments: [],
  options: [],
  constraints: [],
  deadlineSupported: false,
  additionalArguments: false,
  additionalOptions: false,
} as const;

const noEffects = {
  completed: [],
  remaining: [],
  uncertain: [],
  inventoryComplete: true,
} as const;

async function loadKernel() {
  if (!existsSync(join(root, "node_modules", "agent-cli-kernel")))
    return undefined;
  const [
    kernel,
    diagnostics,
    stateModule,
    programs,
    causes,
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
    import("./causes.ts"),
    import("./pin-commands.ts"),
    import("./front-door-commands.ts"),
    import("./repository-settings/repository-settings.ts"),
    import("./pending/command.ts"),
    import("./stop-hook/command.ts"),
    import("./flaky-tests/flaky-tests.ts"),
    import("./state-home.ts"),
  ]);
  return {
    kernel,
    diagnostics,
    stateModule,
    programs,
    causes,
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
    process.exit(1);
  }

  const {
    kernel: { command, contractFor, runProcess, station },
    diagnostics: { diagnosticsAddon },
    stateModule: { stateAddon },
    programs: { programsAddon },
    front: { frontDoorCommands, frontDoorPaths },
    causes: { cliCauses },
    pinCommands: { pinMoveCommand, pinPlanCommand, pinVerifyCommand },
    repoSettingsApply: {
      createRepoSettingsApplyCommand: repoSettingsApplyCommand,
    },
    pending: { pendingCommand },
    stopHook: { stopHookCommand },
    flakyRecord: { createFlakyTestsRecordCommand: flakyTestsRecordCommand },
    stateHome: { frontDoorStateRoot, pendingIdentity },
  } = loaded;

  const home = frontDoorStateRoot(process.env);
  const state = stateAddon({
    root: home ?? join(tmpdir(), "bun-typescript-template-no-state-home"),
    report: pendingIdentity,
  });

  const doctorCommand = command({
    identity: doctorIdentity,
    route: ["doctor"],
    summary:
      "Check that this checkout can run the check command and gates, and name a repair for each failure.",
    input: { ...noInput, options: [homeOption, lintTimingOption] },
    capabilities: { diagnostics: true },
    stations: [
      station(cliCauses, {
        commandIdentity: doctorIdentity,
        causeCode: "SUCCESS_UNCHANGED",
        trigger: "Every readiness check passed.",
        repairAction: null,
        guidance: { next: { kind: "done" } },
        retryDelayPolicy: { kind: "none" },
        reachability: "required",
        unreachableRationale: null,
        independentObservable: `${doctorIdentity}:ready`,
      }),
      station(cliCauses, {
        commandIdentity: doctorIdentity,
        causeCode: "DOMAIN_DOCTOR_CHECK_FAILED",
        trigger: "At least one readiness check failed.",
        repairAction:
          "Apply each failed check's repair, then run bun run doctor again.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Apply each failed check's repair, then run bun run doctor again.",
          },
        },
        retryDelayPolicy: { kind: "none" },
        reachability: "required",
        unreachableRationale: null,
        independentObservable: `${doctorIdentity}:check-failed`,
      }),
    ],
    run: async (input, context) => {
      const report = await doctor(
        root,
        undefined,
        {
          home: input["--home"],
          environment: process.env,
        },
        { slowLint: input["--slow-lint"] },
      );
      const results = report.results.map((result) => ({ ...result }));
      if (report.ready) {
        context.diagnostics.record(
          "doctor.ready",
          { ready: true, resultCount: results.length },
          "info",
        );
        return context.result(
          { commandIdentity: doctorIdentity, causeCode: "SUCCESS_UNCHANGED" },
          {
            message: `${formatDoctorReport(report)}Checkout is ready.`,
            data: { ready: true, results },
            effects: noEffects,
          },
        );
      }
      const failing = results.filter((result) => result.status === "FAIL");
      context.diagnostics.record(
        "doctor.check-failed",
        {
          ready: false,
          failedChecks: failing.map((result) => result.check),
        },
        "warning",
      );
      return context.result(
        {
          commandIdentity: doctorIdentity,
          causeCode: "DOMAIN_DOCTOR_CHECK_FAILED",
        },
        {
          message: formatDoctorReport(report).trimEnd(),
          data: { ready: false, results },
          effects: noEffects,
        },
      );
    },
  });

  const contract = contractFor({
    cli: cliName,
    commands: [
      doctorCommand,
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
