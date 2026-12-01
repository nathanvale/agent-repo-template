import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeUtf8Strict } from "./template-upgrade-git.ts";

export async function mergeReadmeSourcePacket(
  targetFolder: string,
  relativePath: string,
  entries: readonly { readonly kind: string; readonly bytes?: Uint8Array }[],
): Promise<boolean> {
  if (relativePath !== "README.md") return false;
  const texts: string[] = [];
  try {
    for (const entry of entries) {
      if (
        entry.kind !== "file" ||
        entry.bytes === undefined ||
        entry.bytes.includes(0)
      )
        return false;
      texts.push(decodeUtf8Strict(entry.bytes, "README source packet"));
    }
  } catch {
    return false;
  }
  const [oldText = "", newText = "", oursText = ""] = texts;
  const oldLine = /^Source packet: `\/[^`\r\n]*`$/m.exec(oldText)?.[0];
  const newLine = /^Source packet: `~\/[^`\r\n]*`$/m.exec(newText)?.[0];
  if (oldLine === undefined || newLine === undefined) return false;
  const lines = oursText.split("\n");
  if (!lines.includes(oldLine)) return false;
  await writeFile(
    join(targetFolder, relativePath),
    lines.map((line) => (line === oldLine ? newLine : line)).join("\n"),
  );
  return true;
}
