import { join } from "node:path";
import type { ReadableStreamDefaultReader } from "node:stream/web";
import { pathToFileURL } from "node:url";
import {
  type ChildSession,
  type Finished,
  startChildSession,
  streamErrorMessage,
} from "../../scripts/process-runner.ts";
import { toolEnv } from "./tool-env.ts";

const languageServerFallbackRepair =
  "Repair: use the fallback (`bun check --no-script` or `bun run check`) until TypeScript's language server supports `--lsp --stdio` with pull diagnostics again.";

export type LanguageServerDiagnostic = {
  readonly code: number | string | undefined;
  readonly line: number;
  readonly message: string;
};

export type PullDiagnosticsOptions = {
  readonly root: string;
  readonly relativePath: string;
  readonly text: string;
  readonly args?: readonly string[];
  readonly boundMilliseconds?: number;
};

const defaultBoundMilliseconds = 5_000;
const defaultArgs = ["--lsp", "--stdio"] as const;
const headerSeparator = Buffer.from("\r\n\r\n", "utf8");

function fieldOf(record: unknown, key: string): unknown {
  return typeof record === "object" && record !== null && !Array.isArray(record)
    ? Reflect.get(record, key)
    : undefined;
}

function frameMessage(message: unknown): string {
  const body = JSON.stringify(message);
  return `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
}

function parseDiagnostic(entry: unknown): LanguageServerDiagnostic | undefined {
  const range = fieldOf(entry, "range");
  const start = fieldOf(range, "start");
  const line = fieldOf(start, "line");
  const message = fieldOf(entry, "message");
  const code = fieldOf(entry, "code");
  if (typeof line !== "number" || typeof message !== "string") return undefined;
  return {
    code:
      typeof code === "number" || typeof code === "string" ? code : undefined,
    line,
    message,
  };
}

export function extractDiagnostics(
  result: unknown,
): LanguageServerDiagnostic[] {
  const items = fieldOf(result, "items");
  if (!Array.isArray(items))
    throw new Error(
      `TypeScript language server returned no pull-diagnostics items. ${languageServerFallbackRepair}`,
    );
  const parsed: LanguageServerDiagnostic[] = [];
  for (const item of items) {
    const diagnostic = parseDiagnostic(item);
    if (diagnostic === undefined)
      throw new Error(
        `TypeScript language server returned an invalid pull-diagnostics item. ${languageServerFallbackRepair}`,
      );
    parsed.push(diagnostic);
  }
  return parsed;
}

class MessageReader {
  private buffer = Buffer.alloc(0);
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;

  constructor(stdout: ReadableStream<Uint8Array>) {
    this.reader = stdout.getReader();
  }

  async read(): Promise<unknown> {
    for (;;) {
      const separatorIndex = this.buffer.indexOf(headerSeparator);
      if (separatorIndex !== -1) {
        const header = this.buffer
          .subarray(0, separatorIndex)
          .toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (match === null)
          throw new Error(
            `TypeScript language server sent a frame without Content-Length. ${languageServerFallbackRepair}`,
          );
        const bodyLength = Number(match[1]);
        const bodyStart = separatorIndex + headerSeparator.length;
        if (this.buffer.length >= bodyStart + bodyLength) {
          const body = this.buffer
            .subarray(bodyStart, bodyStart + bodyLength)
            .toString("utf8");
          this.buffer = this.buffer.subarray(bodyStart + bodyLength);
          return JSON.parse(body);
        }
      }
      const next = await this.reader.read();
      if (next.done) throw new Error("EOF");
      this.buffer = Buffer.concat([this.buffer, Buffer.from(next.value)]);
    }
  }

  async close(): Promise<void> {
    await this.reader.cancel().catch(() => {});
  }
}

async function readResponse(
  reader: MessageReader,
  send: (message: unknown) => void,
  id: number,
): Promise<unknown> {
  for (;;) {
    const message = await reader.read();
    const method = fieldOf(message, "method");
    const messageId = fieldOf(message, "id");
    if (typeof method === "string" && messageId !== undefined) {
      send({ jsonrpc: "2.0", id: messageId, result: null });
      continue;
    }
    if (messageId !== id) continue;
    const error = fieldOf(message, "error");
    if (error !== undefined) {
      const detail = fieldOf(error, "message");
      throw new Error(
        `TypeScript language server rejected request ${id}: ${typeof detail === "string" ? detail : JSON.stringify(error)}. ${languageServerFallbackRepair}`,
      );
    }
    return fieldOf(message, "result");
  }
}

function sessionFailureDetail(
  finished: Finished,
  boundMilliseconds: number,
  message: string,
  error: unknown,
): string {
  switch (finished.kind) {
    case "exited":
      return finished.timedOut
        ? `TypeScript language server timed out after ${boundMilliseconds} ms.`
        : `TypeScript language server failed (${message}${finished.stderr.trim() === "" ? "" : `; stderr: ${finished.stderr.trim().split("\n")[0]}`}).`;
    case "stream-error":
      return `TypeScript language server ${streamErrorMessage(finished)}.`;
    default: {
      const unhandled: never = finished;
      throw new Error(`Unhandled child outcome: ${String(unhandled)}`, {
        cause: error,
      });
    }
  }
}

export async function pullDiagnostics({
  root,
  relativePath,
  text,
  args = defaultArgs,
  boundMilliseconds = defaultBoundMilliseconds,
}: PullDiagnosticsOptions): Promise<readonly LanguageServerDiagnostic[]> {
  const tsc = join(root, "node_modules/.bin/tsc");
  let session: ChildSession | undefined;
  let reader: MessageReader | undefined;
  const rootUri = pathToFileURL(root).href;
  const documentUri = pathToFileURL(join(root, relativePath)).href;

  try {
    session = startChildSession([tsc, ...args], {
      cwd: root,
      env: toolEnv(),
      limitMilliseconds: boundMilliseconds,
      graceMilliseconds: 500,
    });
    const activeSession = session;
    const send = (message: unknown) =>
      activeSession.write(frameMessage(message));
    reader = new MessageReader(activeSession.stdout);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        processId: process.pid,
        rootUri,
        capabilities: { textDocument: { diagnostic: {} } },
      },
    });
    await readResponse(reader, send, 1);

    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri: documentUri,
          languageId: "typescript",
          version: 1,
          text,
        },
      },
    });
    send({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/diagnostic",
      params: { textDocument: { uri: documentUri } },
    });
    const result = await readResponse(reader, send, 2);
    const diagnostics = extractDiagnostics(result);

    send({ jsonrpc: "2.0", id: 3, method: "shutdown" });
    await readResponse(reader, send, 3);
    send({ jsonrpc: "2.0", method: "exit" });
    activeSession.endInput();
    await activeSession.finished;

    return diagnostics;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes(languageServerFallbackRepair)) throw error;
    if (session === undefined) {
      throw new Error(
        `TypeScript language server failed to start (${message}). ${languageServerFallbackRepair}`,
        { cause: error },
      );
    }
    session.stop();
    const finished = await session.finished;
    const detail = sessionFailureDetail(
      finished,
      boundMilliseconds,
      message,
      error,
    );
    throw new Error(`${detail} ${languageServerFallbackRepair}`, {
      cause: error,
    });
  } finally {
    await reader?.close();
    session?.stop();
  }
}
