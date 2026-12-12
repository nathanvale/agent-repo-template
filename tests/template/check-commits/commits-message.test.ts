import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";

const cli = join(ROOT, "src", "cli.ts");

function runCommitsMessage(
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
) {
  const ran = Bun.spawnSync(
    [process.execPath, cli, "commits", "message", ...args, "--json"],
    {
      cwd: ROOT,
      env: env === undefined ? process.env : { ...process.env, ...env },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    },
  );
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

function envelopeOf(stdout: string) {
  const parsed: unknown = JSON.parse(stdout);
  const result: unknown = Reflect.get(Object(parsed), "result");
  const repairAction: unknown = Reflect.get(Object(result), "repairAction");
  return {
    message: String(Reflect.get(Object(parsed), "message")),
    causeCode: String(Reflect.get(Object(result), "causeCode")),
    repairAction,
  };
}

describe("commits message", () => {
  test("passes a valid conventional commit title and body including dashes inside backticks", () => {
    for (const subject of [
      "feat: govern squash merges",
      "fix(ci): drop per-commit job",
      "refactor!: simplify message rules",
      "docs: allow `\u2014` and `\u2013` in backticks",
    ]) {
      const ran = runCommitsMessage([
        "--subject",
        subject,
        "--body",
        "Inline `\u2014` and fenced:\n```\n\u2013\n```",
      ]);
      expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(0);
      expect(envelopeOf(ran.stdout).causeCode).toBe("SUCCESS_UNCHANGED");
    }
  });

  test("refuses a title without a conventional commit type with a Repair", () => {
    for (const subject of [
      "Update README",
      "FEAT: uppercase type",
      "feat:missing space",
      "unknown: bad type",
      "feat: ",
      "",
    ]) {
      const ran = runCommitsMessage(["--subject", subject]);
      expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
      const envelope = envelopeOf(ran.stdout);
      expect(envelope.causeCode).toBe("DOMAIN_COMMITS_MESSAGE_RED");
      expect(envelope.message).toContain("Repair:");
      expect(String(envelope.repairAction)).toStartWith("Repair: ");
    }
  });

  test("refuses an em dash or en dash outside backticks in title or body", () => {
    for (const args of [
      ["--subject", "feat: reject em dash \u2014 in title"],
      ["--subject", "feat: reject en dash \u2013 in title"],
      [
        "--subject",
        "feat: clean title",
        "--body",
        "Body with em dash \u2014 outside backticks.",
      ],
      [
        "--subject",
        "feat: clean title",
        "--body",
        "Body with en dash \u2013 outside backticks.",
      ],
    ]) {
      const ran = runCommitsMessage(args);
      expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
      const envelope = envelopeOf(ran.stdout);
      expect(envelope.causeCode).toBe("DOMAIN_COMMITS_MESSAGE_RED");
      expect(envelope.message).toContain(
        "replace the dash with a full stop, comma, colon or `to`",
      );
    }
  });

  test("reads PR_TITLE and PR_BODY with --from-env and refuses when PR_TITLE is unset", () => {
    const ok = runCommitsMessage(["--from-env"], {
      PR_TITLE: "ci: check squash message from env",
      PR_BODY: "Closes #299",
    });
    expect(ok.exitCode, `${ok.stderr}${ok.stdout}`).toBe(0);
    expect(envelopeOf(ok.stdout).causeCode).toBe("SUCCESS_UNCHANGED");

    const bad = runCommitsMessage(["--from-env"], {
      PR_TITLE: "no type here",
      PR_BODY: "",
    });
    expect(bad.exitCode, `${bad.stderr}${bad.stdout}`).toBe(3);
    expect(envelopeOf(bad.stdout).causeCode).toBe("DOMAIN_COMMITS_MESSAGE_RED");

    const missing = runCommitsMessage(["--from-env"], {
      PR_TITLE: undefined,
      PR_BODY: undefined,
    });
    expect(missing.exitCode, `${missing.stderr}${missing.stdout}`).toBe(3);
    expect(envelopeOf(missing.stdout).causeCode).toBe(
      "DOMAIN_COMMITS_MESSAGE_MISSING",
    );
  });
});
