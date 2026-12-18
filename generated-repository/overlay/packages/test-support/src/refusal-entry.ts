declare const refusalDocsUrlBrand: unique symbol;
export type RefusalDocsUrl = `https://${string}` & {
  readonly [refusalDocsUrlBrand]: "RefusalDocsUrl";
};

declare const refusalLineBrand: unique symbol;
export type RefusalLine = `${string}Repair: ${string} (https://${string})` & {
  readonly [refusalLineBrand]: "RefusalLine";
};

const refusalDocsBase =
  "https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/";

const docsSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const docsUrlPattern = new RegExp(
  `^${refusalDocsBase.replaceAll(".", "\\.")}[a-z0-9]+(?:-[a-z0-9]+)*\\.md(?:#[a-z0-9]+(?:-[a-z0-9]+)*)?$`,
);
const namedRepair = /Repair: \S/;
const endsSentence = /[.!?]$/;
const docsSuffix = new RegExp(
  ` \\(${refusalDocsBase.replaceAll(".", "\\.")}[a-z0-9]+(?:-[a-z0-9]+)*\\.md(?:#[a-z0-9]+(?:-[a-z0-9]+)*)?\\)$`,
);

function isRefusalDocsUrl(value: string): value is RefusalDocsUrl {
  return docsUrlPattern.test(value);
}

function isRefusalLine(value: string): value is RefusalLine {
  return namedRepair.test(value) && docsSuffix.test(value);
}

type RefusalDocsTarget = {
  readonly page: string;
  readonly fragment?: string;
};

export function refusalDocsUrl(target: RefusalDocsTarget): RefusalDocsUrl {
  if (!docsSlug.test(target.page)) {
    throw new Error(
      `refusalDocsUrl: page "${target.page}" must be a lowercase kebab-case slug.`,
    );
  }
  if (target.fragment !== undefined && !docsSlug.test(target.fragment)) {
    throw new Error(
      `refusalDocsUrl: fragment "${target.fragment}" must be a lowercase kebab-case slug.`,
    );
  }
  const address =
    target.fragment === undefined
      ? `${refusalDocsBase}${target.page}.md`
      : `${refusalDocsBase}${target.page}.md#${target.fragment}`;
  if (!isRefusalDocsUrl(address)) {
    throw new Error(`refusalDocsUrl: invalid docs address "${address}".`);
  }
  return address;
}

type RefusalLineParts = {
  readonly cause: string;
  readonly repair: string;
  readonly docs: RefusalDocsUrl;
};

export function refusalLine(parts: RefusalLineParts): RefusalLine {
  const cause = parts.cause.trim();
  const repair = parts.repair.trim();
  if (cause === "" || repair === "") {
    throw new Error("refusalLine requires a non-empty cause and repair.");
  }
  const stop = endsSentence.test(cause) ? "" : ".";
  const repairStop = endsSentence.test(repair) ? "" : ".";
  const formatted = `${cause}${stop} Repair: ${repair}${repairStop} (${parts.docs})`;
  if (!isRefusalLine(formatted)) {
    throw new Error(
      "refusalLine produced a line without Repair or a docs link.",
    );
  }
  return formatted;
}

export type EntryRefusal = {
  readonly check: string;
  readonly repair: string;
  readonly docs: RefusalDocsUrl;
  readonly exitCode?: number;
  readonly causeWithRepair?: "named" | "as-is";
};

export function entryRefusalOf(
  check: string,
  docs: RefusalDocsUrl = refusalDocsUrl({
    page: check.replaceAll(":", "-"),
  }),
): EntryRefusal {
  return {
    check,
    repair: `fetch the base with git fetch origin main, or pass BASE=<commit> that this clone holds, then run bun run ${check} again from the repository root.`,
    docs,
  };
}

function causeOf(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).trim();
  return text === "" ? "it failed and gave no message" : text;
}

function withDocsLink(
  text: string,
  docs: RefusalDocsUrl,
  fallbackCause: string,
): RefusalLine {
  if (isRefusalLine(text)) return text;
  const at = text.lastIndexOf("Repair: ");
  const cause = at > 0 ? text.slice(0, at).trim() : fallbackCause;
  const repair = text.slice(at + "Repair: ".length).trim();
  return refusalLine({ cause, repair, docs });
}

export function refusalOf(error: unknown, refusal: EntryRefusal): RefusalLine {
  const cause = causeOf(error);
  if (refusal.causeWithRepair === "as-is" && namedRepair.test(cause)) {
    return withDocsLink(cause, refusal.docs, refusal.check);
  }
  const named = cause.startsWith(`${refusal.check}: `)
    ? cause
    : `${refusal.check}: ${cause}`;
  if (namedRepair.test(named)) {
    return withDocsLink(named, refusal.docs, refusal.check);
  }
  return refusalLine({
    cause: named,
    repair: refusal.repair,
    docs: refusal.docs,
  });
}

function refuse(text: RefusalLine): void {
  process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
}

export async function runEntry(
  refusal: EntryRefusal,
  main: () => number | Promise<number>,
): Promise<void> {
  try {
    process.exitCode = await main();
  } catch (error) {
    refuse(refusalOf(error, refusal));
    process.exitCode = refusal.exitCode ?? 1;
  }
}
