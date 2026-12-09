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
      readonly kind: "comment";
    };

const quotes: ReadonlySet<string> = new Set(["'", '"', "`"]);

function literalEnd(text: string, start: number): number {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    if (char === "\n" && quote !== "`") return index;
    index += 1;
  }
  return text.length;
}

function scanBlock(text: string): BlockScan {
  const segments: BlockSegment[] = [];
  let codeStart = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (quotes.has(char)) {
      const end = literalEnd(text, index);
      segments.push(
        { kind: "code", text: text.slice(codeStart, index) },
        { kind: "literal", text: text.slice(index, end) },
      );
      codeStart = end;
      index = end;
      continue;
    }
    const next = text[index + 1];
    if (char === "/" && (next === "/" || next === "*")) {
      return { kind: "comment" };
    }
    index += 1;
  }
  segments.push({ kind: "code", text: text.slice(codeStart) });
  return { kind: "segments", segments };
}

function normalizeCode(code: string): string {
  return code
    .replace(/\s+/g, " ")
    .replace(/([([{])\s+/g, "$1")
    .replace(/,?\s*([)\]}])/g, "$1");
}

function normalizeBlock(text: string): string | undefined {
  const scan = scanBlock(text);
  if (scan.kind === "comment") return undefined;
  const last = scan.segments.length - 1;
  return scan.segments
    .map((segment, index) => {
      if (segment.kind === "literal") return segment.text;
      const code = normalizeCode(segment.text);
      const leading = index === 0 ? code.trimStart() : code;
      return index === last ? leading.trimEnd() : leading;
    })
    .join("");
}

export function formattedBlockMatches(left: string, right: string): boolean {
  const normalizedLeft = normalizeBlock(left);
  return (
    normalizedLeft !== undefined && normalizedLeft === normalizeBlock(right)
  );
}
