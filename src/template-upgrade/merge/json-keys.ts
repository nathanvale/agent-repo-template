const JSON_TOKEN =
  /("(?:[^"\\]|\\.)*")((?:\s|\/\/[^\r\n]*(?=[\r\n])|\/\*(?:[^*]|\*(?!\/))*\*\/)*:)?|\/\/.*|\/\*[\s\S]*?\*\/|[[\]{}]/g;
const CONFLICT_HUNK =
  /^<{7} ours\r?\n([\s\S]*?)(?:^\|{7} old\r?\n[\s\S]*?)?^={7}\r?\n([\s\S]*?)^>{7} new(?:\r?\n|$)/gm;

function decodedMemberName(quotedName: string): string {
  try {
    return String(JSON.parse(quotedName));
  } catch {
    return quotedName;
  }
}

function repeatsMember(text: string): boolean {
  const scopes: Set<string>[] = [];
  for (const [token, quotedName, colon] of text.matchAll(JSON_TOKEN)) {
    const names = scopes.at(-1);
    if (quotedName !== undefined && colon !== undefined) {
      const name = decodedMemberName(quotedName);
      if (names?.has(name)) {
        return true;
      }
      names?.add(name);
    } else if (token === "{" || token === "[") {
      scopes.push(new Set());
    } else if (token === "}" || token === "]") {
      scopes.pop();
    }
  }
  return false;
}

export function oursAndNextText(
  markedText: string,
): readonly [ours: string, next: string] {
  return [
    markedText.replace(CONFLICT_HUNK, "$1"),
    markedText.replace(CONFLICT_HUNK, "$2"),
  ];
}

export function mergeDuplicatesMember(mergedText: string): boolean {
  return oursAndNextText(mergedText).some(repeatsMember);
}
