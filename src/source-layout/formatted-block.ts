type BlockSegment = {
  readonly kind: "code" | "literal";
  readonly text: string;
};

type BlockScan =
  | {
      readonly kind: "segments";
      readonly segments: readonly BlockSegment[];
    }
  | {
      readonly kind: "unjudged";
    };

const quotes: ReadonlySet<string> = new Set(["'", '"', "`"]);

function literalEnd(text: string, start: number): number | undefined {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    index += 1;
  }
  return undefined;
}

function scanBlock(text: string): BlockScan {
  const segments: BlockSegment[] = [];
  let codeStart = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "/") return { kind: "unjudged" };
    if (quotes.has(char)) {
      const end = literalEnd(text, index);
      if (end === undefined) return { kind: "unjudged" };
      const literal = text.slice(index, end);
      if (char === "`" && literal.includes("${")) return { kind: "unjudged" };
      segments.push(
        { kind: "code", text: text.slice(codeStart, index) },
        { kind: "literal", text: literal },
      );
      codeStart = end;
      index = end;
      continue;
    }
    index += 1;
  }
  segments.push({ kind: "code", text: text.slice(codeStart) });
  return { kind: "segments", segments };
}

function normalizeCode(code: string): string {
  return code
    .replace(/([([{])\s+/g, "$1")
    .replace(/,?\s*([)\]}])/g, "$1")
    .replace(/,\s+/g, ", ");
}

function normalizeSegments(segments: readonly BlockSegment[]): string {
  const last = segments.length - 1;
  return segments
    .map((segment, index) => {
      if (segment.kind === "literal") return segment.text;
      const code = normalizeCode(segment.text);
      const leading = index === 0 ? code.trimStart() : code;
      return index === last ? leading.trimEnd() : leading;
    })
    .join("");
}

export function formattedBlockMatches(
  renamedBlock: string,
  addedBlock: string,
): boolean {
  const renamed = scanBlock(renamedBlock);
  const added = scanBlock(addedBlock);
  if (renamed.kind === "unjudged" || added.kind === "unjudged") return false;
  return (
    normalizeSegments(renamed.segments) === normalizeSegments(added.segments)
  );
}
