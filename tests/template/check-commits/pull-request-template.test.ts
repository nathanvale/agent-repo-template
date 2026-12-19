import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const cli = join(ROOT, "src", "cli.ts");

type Section = { readonly heading: string; readonly text: string };

const repositoryTemplateSections: readonly Section[] = [
  { heading: "Acceptance criteria", text: "> The body follows the template." },
  { heading: "Summary", text: "A short summary." },
  {
    heading: "Evidence",
    text: "- **Before:** refused\n  **After:** passes",
  },
  { heading: "Decisions in this change", text: "None." },
  {
    heading: "Merge Danger",
    text: "**Door:** two-way\n\n**Blast Radius:** tests",
  },
];

function bodyOf(parts: readonly Section[]): string {
  return [
    "Closes #540",
    ...parts.map(({ heading, text }) => `## ${heading}\n\n${text}`),
  ].join("\n\n");
}

const fullBody = bodyOf(repositoryTemplateSections);

function checkBody(body: string, root: string = ROOT) {
  const ran = Bun.spawnSync(
    [
      process.execPath,
      cli,
      "commits",
      "message",
      "--from-env",
      "--root",
      root,
      "--json",
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PR_TITLE: "feat: follow the template",
        PR_BODY: body,
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    },
  );
  const parsed: unknown = JSON.parse(ran.stdout.toString());
  const result: unknown = Reflect.get(Object(parsed), "result");
  const failures: unknown = Reflect.get(
    Object(Reflect.get(Object(result), "data")),
    "failures",
  );
  return {
    exitCode: ran.exitCode,
    output: `${ran.stderr.toString()}${ran.stdout.toString()}`,
    message: String(Reflect.get(Object(parsed), "message")),
    rules: Array.isArray(failures)
      ? failures.map((failure: unknown) =>
          String(Reflect.get(Object(failure), "rule")),
        )
      : [],
  };
}

function expectTemplateRefusal(
  body: string,
  named: readonly string[],
  rules: readonly string[] = ["template-section"],
) {
  const checked = checkBody(body);
  expect(checked.exitCode, checked.output).toBe(3);
  expect(checked.rules, checked.output).toEqual([...rules]);
  for (const text of named) expect(checked.message).toContain(text);
  expect(checked.message).toContain(".github/pull_request_template.md");
}

describe("pull request body template sections", () => {
  test("passes a body holding every section of the repository's template in order", () => {
    const checked = checkBody(fullBody);
    expect(checked.exitCode, checked.output).toBe(0);
    expect(checked.rules).toEqual([]);
  });

  test("refuses a body missing any one template section and names that heading", () => {
    for (const removed of repositoryTemplateSections.filter(
      ({ heading }) => heading !== "Decisions in this change",
    )) {
      expectTemplateRefusal(
        bodyOf(
          repositoryTemplateSections.filter((section) => section !== removed),
        ),
        [`heading "${removed.heading}"`],
      );
    }
  });

  test("leaves a missing Decisions in this change heading to the decision-section rule alone", () => {
    const checked = checkBody(
      bodyOf(
        repositoryTemplateSections.filter(
          ({ heading }) => heading !== "Decisions in this change",
        ),
      ),
    );
    expect(checked.exitCode, checked.output).toBe(3);
    expect(checked.rules).toEqual(["decision-section"]);
  });

  test("matches headings and labels without regard to case or a trailing colon", () => {
    const body = fullBody
      .replace("## Acceptance criteria", "## Acceptance Criteria")
      .replace("## Evidence", "## Evidence:")
      .replace("**Door:** two-way", "**Door**: two-way")
      .replace("**Blast Radius:**", "**Blast radius:**");
    const checked = checkBody(body);
    expect(checked.exitCode, checked.output).toBe(0);
  });

  test("refuses a Merge Danger section without its Door or Blast Radius label", () => {
    for (const label of ["Door:", "Blast Radius:"]) {
      const body = fullBody.replace(`**${label}**`, label);
      expectTemplateRefusal(body, [`label **${label}**`]);
    }
  });

  test("refuses a template placeholder left in the body", () => {
    const body = fullBody.replace(
      "**Door:** two-way",
      "**Door:** <one-way or two-way>",
    );
    expectTemplateRefusal(body, ["`**Door:** <one-way or two-way>`"]);
  });

  test("passes a placeholder line shown inside a code block", () => {
    const body = fullBody.replace(
      "A short summary.",
      "```text\n<diagram, diff-sketch, or tree>\n```",
    );
    const checked = checkBody(body);
    expect(checked.exitCode, checked.output).toBe(0);
  });

  test("passes a placeholder line inside a fence indented in a list item", () => {
    const body = fullBody.replace(
      "A short summary.",
      "- the shape:\n\n  ```text\n  <diagram, diff-sketch, or tree>\n  ```",
    );
    const checked = checkBody(body);
    expect(checked.exitCode, checked.output).toBe(0);
  });

  test("passes a placeholder line inside a code fence left open at the end of the body", () => {
    const checked = checkBody(
      `${fullBody}\n\n\`\`\`text\n<diagram, diff-sketch, or tree>\n`,
    );
    expect(checked.exitCode, checked.output).toBe(0);
  });

  test("counts only level-two headings as template sections", () => {
    expectTemplateRefusal(fullBody.replace("## Summary", "### Summary"), [
      'heading "Summary"',
    ]);
  });

  test("keeps HTML elements and autolinks of the template out of the placeholder lines", () => {
    const root = testFolder("pull-request-template-");
    mkdirSync(join(root, ".github"));
    writeFileSync(
      join(root, ".github", "pull_request_template.md"),
      "## Notes\n\n<details>\n<summary>Notes</summary>\n</details>\n\nSee <https://example.com/guide>\n\n<what changed>\n",
    );
    const kept = checkBody(
      "Closes #540\n\n## Notes\n\n<details>\n<summary>Notes</summary>\n</details>\n\nSee <https://example.com/guide>\n\nThe parser.\n\n## Decisions in this change\n\nNone.",
      root,
    );
    expect(kept.exitCode, kept.output).toBe(0);
    const unfilled = checkBody(
      "Closes #540\n\n## Notes\n\n<what changed>\n\n## Decisions in this change\n\nNone.",
      root,
    );
    expect(unfilled.exitCode, unfilled.output).toBe(3);
    expect(unfilled.message).toContain("`<what changed>`");
  });

  test("finds a template in docs/ when .github/ and the root hold none", () => {
    const root = testFolder("pull-request-template-");
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "pull_request_template.md"), "## Risk\n");
    const checked = checkBody(fullBody, root);
    expect(checked.exitCode, checked.output).toBe(3);
    expect(checked.message).toContain('heading "Risk"');
    expect(checked.message).toContain("docs/pull_request_template.md");
  });

  test("refuses a template that is not valid UTF-8", () => {
    const root = testFolder("pull-request-template-");
    mkdirSync(join(root, ".github"));
    writeFileSync(
      join(root, ".github", "pull_request_template.md"),
      new Uint8Array([0x23, 0x23, 0x20, 0xff, 0xfe, 0x0a]),
    );
    const checked = checkBody(fullBody, root);
    expect(checked.exitCode, checked.output).toBe(3);
    expect(checked.rules).toEqual(["template-section"]);
    expect(checked.message).toContain("not valid UTF-8");
  });

  test("refuses sections out of the template's order", () => {
    const [first, second, ...rest] = repositoryTemplateSections;
    if (first === undefined || second === undefined)
      throw new Error("no sections");
    expectTemplateRefusal(bodyOf([second, first, ...rest]), [
      "out of the template's order",
    ]);
  });

  test("reads the required headings from the repository's own template", () => {
    const root = testFolder("pull-request-template-");
    mkdirSync(join(root, ".github"));
    writeFileSync(
      join(root, ".github", "pull_request_template.md"),
      "## Risk\n\n<what could break>\n",
    );
    const missing = checkBody(fullBody, root);
    expect(missing.exitCode, missing.output).toBe(3);
    expect(missing.message).toContain('heading "Risk"');

    const filled = checkBody(`${fullBody}\n\n## Risk\n\nNone.`, root);
    expect(filled.exitCode, filled.output).toBe(0);
  });

  test("passes with a notice when the repository has no template", () => {
    const checked = checkBody(
      "Closes #540\n\n## Decisions in this change\n\nNone.",
      testFolder("pull-request-template-"),
    );
    expect(checked.exitCode, checked.output).toBe(0);
    expect(checked.message).toContain("No pull request template");
  });

  test("refuses a template path it cannot read", () => {
    const root = testFolder("pull-request-template-");
    mkdirSync(join(root, ".github", "pull_request_template.md"), {
      recursive: true,
    });
    const checked = checkBody(fullBody, root);
    expect(checked.exitCode, checked.output).toBe(3);
    expect(checked.rules).toEqual(["template-section"]);
    expect(checked.message).toContain("could not be read");
  });
});
