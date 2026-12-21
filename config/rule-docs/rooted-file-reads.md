# rooted-file-reads

A path-based file read, write, or open call in `src/` or `scripts/` outside `agent-cli-kernel/rooted-file` and `strict-text.ts`.

## Why

Path-based calls such as `readFileSync`, `writeFileSync`, `openSync`, `copyFileSync`, `createReadStream`, `createWriteStream`, `appendFileSync`, `readFile`, `writeFile`, `appendFile`, `open`, `Bun.file`, and `Bun.write` follow symbolic links by default, can escape the repository root, and can block indefinitely on a named pipe (FIFO). Checking a path with `lstatSync` or `existsSync` before opening it leaves a window where the entry can be swapped before the open runs.

`readRootedFile` and `writeRootedFile` from `agent-cli-kernel/rooted-file` (and `readRootedText` from `strict-text.ts`) confine paths to an explicit root, open with `O_NOFOLLOW | O_NONBLOCK`, check `fstatSync` on the open descriptor (`isFile()`, `nlink === 1`, byte limit), and recheck the target and its ancestors after opening.

`writeRootedFile` is also the durable write: it writes a new temporary file beside the target, syncs it, renames it over the target, then syncs the parent folder and reads the bytes back. A step that fails up to and including publication returns `failed` with its `step` (`open`, `chmod`, `write`, `file-sync`, `rename`, `link` or `already-exists`) and error `code`, leaving the target unchanged. After publication (the rename, or the link with `createOnly`), `unconfirmed` gives its `step`: after `unlink-temp` the target was linked but the temporary file may remain; after `folder-sync` the new bytes may not survive a crash; after `read-back` the target changed but its bytes or mode do not match. Handle both; never treat either as written. Pass `{ mode: "keep" }` to keep an existing target's permission bits, or a number to set them; with no option the new file gets the default mode. Pass `{ createOnly: true }` to refuse an existing target as `failed` with `already-exists`. The options need kernel Pin 192ece7c or later; an invalid option throws instead of returning a result.

Residual race: Node and Bun do not expose `openat` or `O_RESOLVE_BENEATH`, so ancestors are checked by path and an ancestor swapped to a symbolic link and restored between the ancestor walk and the post-open recheck is not detected. Every read and write is checked, opened without following the final link, rechecked.

Presence and metadata checks (`existsSync`, `lstatSync`, `statSync`, `lstat`) are admitted by this rule because the rooted reader rechecks at the open descriptor and has no rooted stat equivalent. Toolchain lookups under `node_modules` are exempt by file list because `bunfig.toml` uses an isolated linker with symbolic links and hard links on Linux.

The rule also refuses an opener taken without a call, because the call then happens where the rule cannot see it: a member read off a namespace (`fs.readFileSync` passed as an argument), a name destructured in a variable declaration's object pattern (computed keys and nested patterns included), and a re-export (`export *`, `export * as`, `default` and `promises` included). Type-only re-exports and `typeof` checks are admitted.

## Bad

```ts
import { readFileSync, writeFileSync } from "node:fs";

const text = readFileSync(path, "utf8");
writeFileSync(path, text);
```

## Good

```ts
import { readRootedFile, writeRootedFile } from "agent-cli-kernel/rooted-file";
import { encodeStrict, readRootedText } from "./strict-text.ts";

const read = readRootedText(root, relPath, 64 * 1024);
if (read.kind !== "read") throw new Error(read.kind === "missing" ? "missing" : read.message);

const encoded = encodeStrict(read.text);
if (encoded.kind !== "ok") throw new Error("unpaired surrogate");

const written = writeRootedFile(root, relPath, encoded.bytes);
if (written.kind === "unconfirmed") throw new Error(`${written.step}: ${written.message}`);
if (written.kind !== "written") {
  throw new Error(written.kind === "missing" ? "missing" : written.message);
}

const raw = readRootedFile(root, relPath, 64 * 1024);
if (raw.kind !== "read") throw new Error(raw.kind === "missing" ? "missing" : raw.message);
```
