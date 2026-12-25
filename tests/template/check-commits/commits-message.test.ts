import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateMessage } from "../../../src/commits/commits.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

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
  const failures: unknown = Reflect.get(
    Object(Reflect.get(Object(result), "data")),
    "failures",
  );
  return {
    message: String(Reflect.get(Object(parsed), "message")),
    causeCode: String(Reflect.get(Object(result), "causeCode")),
    repairAction,
    rules: Array.isArray(failures)
      ? failures.map((failure: unknown) =>
          String(Reflect.get(Object(failure), "rule")),
        )
      : [],
  };
}

const decisionSection = "## Decisions in this change\n\nNone.\n";
const ticketedBody = `Closes #12.\n\n${decisionSection}`;

const rootWithoutTemplate = testFolder("commits-message-");

const pullRequestTitle = "feat: check pull request bodies";

function runPullRequestBody(body: string) {
  return runCommitsMessage(["--from-env", "--root", rootWithoutTemplate], {
    PR_TITLE: pullRequestTitle,
    PR_BODY: body,
  });
}

async function failuresOfBody(body: string) {
  const verdict = await evaluateMessage({
    fromEnv: true,
    subject: pullRequestTitle,
    body,
    root: rootWithoutTemplate,
    base: undefined,
  });
  if (verdict.kind !== "checked") throw new Error(verdict.reason);
  return verdict.failures;
}

async function expectBodyPasses(body: string) {
  expect(await failuresOfBody(body), body).toEqual([]);
}

async function expectBodyRefused(body: string, rules: readonly string[]) {
  const failures = await failuresOfBody(body);
  expect(
    failures.map(({ rule }): string => rule),
    body,
  ).toEqual([...rules]);
  return failures.map(({ detail, repair }) => `${detail} ${repair}`).join(" ");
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
    const ok = runCommitsMessage(
      ["--from-env", "--root", rootWithoutTemplate],
      {
        PR_TITLE: "ci: check squash message from env",
        PR_BODY: "Closes #299\n\n## Decisions in this change\n\nNone.",
      },
    );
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

  test("accepts each ticket line form in a pull request body", async () => {
    for (const ticketLine of [
      "Closes #12",
      "Closes #12.",
      "Closes nathanvale/agent-repo-template#12. Lane: Opus builder.",
      "Closes #400. Part of #387.",
      "Part of #387.",
      "Part of nathanvale/agent-cli-kernel#7",
      "No ticket: kernel Pin move.",
      "- Closes #12",
      "closes #12",
      "CLOSES #12.",
    ])
      await expectBodyPasses(
        `Summary first.\n\n${ticketLine}\n\n${decisionSection}`,
      );
  });

  test("refuses a pull request body with no ticket line, naming the placeholder when it is unfilled", async () => {
    const unfilled = await expectBodyRefused(
      `Closes #<ticket number>\n\n${decisionSection}`,
      ["ticket-line"],
    );
    expect(unfilled).toContain("`Closes #<ticket number>`");
    expect(unfilled).toContain("`No ticket: <reason>`");
    for (const placeholder of ["No ticket: <reason>", "No ticket: <b></b>"]) {
      const message = await expectBodyRefused(
        `${placeholder}\n\n${decisionSection}`,
        ["ticket-line"],
      );
      expect(message).toContain(
        `keeps the unfilled template line \`${placeholder}\``,
      );
    }
    for (const ticketLine of [
      "",
      "See #12 for background.",
      "This is part of #12.",
      "No ticket:",
      "No ticket:   ",
      "Closes the gap.",
      "Closes #12x",
      "Fixes #12",
      "`Closes #12`",
      "PART OF #12",
      "part of #12",
      "no ticket: release",
    ])
      await expectBodyRefused(`${ticketLine}\n\n${decisionSection}`, [
        "ticket-line",
      ]);
    await expectBodyRefused(`<!--\nCloses #12\n-->\n\n${decisionSection}`, [
      "ticket-line",
      "stray-closing-keyword",
    ]);
  });

  test("refuses a closing keyword with an issue reference that does not start its line", async () => {
    for (const stray of [
      "This must not close #409.",
      "This will fix #409.",
      "This will resolve #409.",
      "It also Resolves nathanvale/agent-cli-kernel#4.",
      "The bug was fixed https://github.com/nathanvale/agent-cli-kernel/issues/5 last week.",
      "Then CLOSED: #6.",
      "- keep this open; closes #7",
      "This change fixes\n#409 for good.",
      "This change fixes  \n#409 for good.",
      "It closes http://github.com/nathanvale/agent-cli-kernel/issues/5 too.",
      "Hidden <!-- this fixes #7 --> note.",
      "<!--\nthis fixes #7\n-->",
    ]) {
      const message = await expectBodyRefused(`${ticketedBody}\n${stray}\n`, [
        "stray-closing-keyword",
      ]);
      expect(message).toContain("leaves #N open");
    }
  });

  test("refuses a closing keyword at a line start split from its reference or kept inside a comment", async () => {
    for (const stray of [
      "Closes\n#409",
      "Closes  \n#409",
      "<!--\nCloses #9\n-->",
    ])
      await expectBodyRefused(`Part of #1\n\n${decisionSection}\n${stray}\n`, [
        "stray-closing-keyword",
      ]);
  });

  test("passes closing lines, bare references and closing keywords inside code", async () => {
    for (const line of [
      "Fixes #13.",
      "resolved #14 on its own line.",
      "Closes #13, closes #14.",
      "Closes #13 and fixes #14.",
      "Fixes #13 and resolves nathanvale/agent-cli-kernel#4.",
      "Closes #13\nfixes #14 too.",
      "This leaves #409 open.",
      "A closed-loop check for #409.",
      "Never write `closes #409` mid-sentence.",
      "```\nthis must not close #409\n```",
    ])
      await expectBodyPasses(`${ticketedBody}\n${line}\n`);
  });

  test("refuses a pull request body without a Decisions in this change heading", async () => {
    const message = await expectBodyRefused("Closes #12.\n\nNone.\n", [
      "decision-section",
    ]);
    expect(message).toContain("`## Decisions in this change`");
    for (const section of [
      "## Decisions\n\nNone.",
      "Decisions in this change\n\nNone.",
      "```\n## Decisions in this change\n```",
      "## Decisions in this change later",
    ])
      await expectBodyRefused(`Closes #12.\n\n${section}\n`, [
        "decision-section",
      ]);
    for (const section of [
      "# Decisions in this change",
      "### Decisions in this change",
      "Decisions in this change\n---",
      "## Decisions in this change ##",
    ])
      await expectBodyPasses(`Closes #12.\n\n${section}\n\nNone.\n`);
  });

  test("reports every broken pull request body rule in one refusal", () => {
    const ran = runPullRequestBody("Then CLOSED: #6.");
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    const envelope = envelopeOf(ran.stdout);
    expect(envelope.causeCode).toBe("DOMAIN_COMMITS_MESSAGE_RED");
    expect(envelope.rules).toEqual([
      "ticket-line",
      "stray-closing-keyword",
      "decision-section",
    ]);
    expect(envelope.message.match(/Repair:/g)).toHaveLength(1);
    expect(envelope.message).toContain("has no visible line of its own");
  });

  test("checks commit messages from --subject and --body against the commit message rules only", () => {
    const ran = runCommitsMessage([
      "--subject",
      "feat: clean title",
      "--body",
      "This must not close #409.",
    ]);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(0);
  });

  test("the pull request templates refuse until their ticket line is filled in", async () => {
    for (const path of [
      ".github/pull_request_template.md",
      "generated-repository/github-templates/pull_request_template.md",
    ]) {
      const template = readFileSync(join(ROOT, path), "utf8");
      await expectBodyRefused(template, ["ticket-line"]);
      await expectBodyPasses(
        template.replace("Closes #<ticket number>", "Closes #12"),
      );
    }
  });
});
