import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testFolder } from "./test-folder.ts";

export type PublishedVersion = {
  readonly version: string;
  readonly publishedAt: Date;
};

function tarball(name: string, version: string): Uint8Array {
  const folder = testFolder("package-source-");
  try {
    mkdirSync(join(folder, "package"));
    writeFileSync(
      join(folder, "package/package.json"),
      JSON.stringify({ name, version }),
    );
    const packed = Bun.spawnSync(
      ["tar", "-czf", "-", "-C", folder, "package"],
      { stdout: "pipe", stderr: "pipe" },
    );
    return packed.stdout;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function startPackageSource(
  name: string,
  published: readonly PublishedVersion[],
) {
  const tarballs = new Map(
    published.map(({ version }) => [version, tarball(name, version)]),
  );
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, origin } = new URL(request.url);
      if (pathname === `/${name}`) {
        const versions = Object.fromEntries(
          published.map(({ version }) => [
            version,
            {
              name,
              version,
              dist: {
                tarball: `${origin}/${name}/-/${name}-${version}.tgz`,
                integrity: `sha512-${new Bun.CryptoHasher("sha512")
                  .update(tarballs.get(version) ?? "")
                  .digest("base64")}`,
              },
            },
          ]),
        );
        const time = Object.fromEntries(
          published.map(({ version, publishedAt }) => [
            version,
            publishedAt.toISOString(),
          ]),
        );
        const latest = published.at(-1)?.version;
        return Response.json({
          name,
          "dist-tags": { latest },
          versions,
          time,
        });
      }
      const file = /^\/[^/]+\/-\/[^/]+-(.+)\.tgz$/.exec(pathname)?.[1];
      const body = file === undefined ? undefined : tarballs.get(file);
      return body === undefined
        ? new Response("not found", { status: 404 })
        : new Response(new Blob([Uint8Array.from(body)]));
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}
