import { afterEach, expect, test } from "bun:test";
import { toolEnv } from "../../support/tool-env.ts";

const inherited = ["TURBO_FORCE", "TURBO_TOKEN", "TURBO_TELEMETRY_DISABLED"];
const before = new Map(inherited.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const [name, value] of before)
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
});

test("the tool environment turns telemetry and the update notice off", () => {
  const env = toolEnv();
  expect(env.TURBO_TELEMETRY_DISABLED).toBe("1");
  expect(env.TURBO_NO_UPDATE_NOTIFIER).toBe("1");
});

test("the tool environment strips every inherited TURBO_ variable and keeps the others", () => {
  process.env.TURBO_FORCE = "true";
  process.env.TURBO_TOKEN = "inherited";
  process.env.TURBO_TELEMETRY_DISABLED = "0";
  const env = toolEnv();
  expect(env.TURBO_FORCE).toBeUndefined();
  expect(env.TURBO_TOKEN).toBeUndefined();
  expect(env.TURBO_TELEMETRY_DISABLED).toBe("1");
  expect(env.PATH).toBe(process.env.PATH ?? "");
});

test("a value passed in wins over the stripped environment", () => {
  expect(toolEnv({ TURBO_FORCE: "true" }).TURBO_FORCE).toBe("true");
});
