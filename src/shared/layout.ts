import { CliError } from "./cli-error.ts";

export type FrontDoorPackage = `packages/${string}`;

export type Layout =
  | { readonly kind: "one-package" }
  | { readonly kind: "workspace"; readonly frontDoorPackage: FrontDoorPackage };

export const ONE_PACKAGE_LAYOUT: Layout = { kind: "one-package" };

const TEMPLATE_PACKAGES: readonly FrontDoorPackage[] = [
  "packages/test-support",
  "packages/repository-checks",
];

export const FRONT_DOOR_PACKAGE_OPTION = "--front-door-package";

export type FrontDoorPackageRead =
  | { readonly ok: true; readonly layout: Layout }
  | { readonly ok: false; readonly problem: string };

const PACKAGES_FOLDER = "packages/";
const PLAIN_SEGMENT = /^[a-z0-9][a-z0-9._-]*$/;

function refused(problem: string): FrontDoorPackageRead {
  return { ok: false, problem };
}

function readFrontDoorPackage(value: string): FrontDoorPackageRead {
  const quoted = JSON.stringify(value);
  if (!value.startsWith(PACKAGES_FOLDER))
    return refused(
      `${FRONT_DOOR_PACKAGE_OPTION} ${quoted} is not under packages/`,
    );
  const segment = value.slice(PACKAGES_FOLDER.length);
  if (!PLAIN_SEGMENT.test(segment))
    return refused(
      `${FRONT_DOOR_PACKAGE_OPTION} ${quoted} is not packages/ and one plain folder name (lowercase letters, digits, ".", "_" or "-", starting with a letter or digit)`,
    );
  const frontDoorPackage: FrontDoorPackage = `packages/${segment}`;
  if (TEMPLATE_PACKAGES.includes(frontDoorPackage))
    return refused(
      `${FRONT_DOOR_PACKAGE_OPTION} ${quoted} is a folder the template writes its own package to`,
    );
  return { ok: true, layout: { kind: "workspace", frontDoorPackage } };
}

export function frontDoorPackageName(
  frontDoorPackage: FrontDoorPackage,
): string {
  return frontDoorPackage.slice(PACKAGES_FOLDER.length);
}

export function layoutOf(frontDoorPackage: string | undefined): Layout {
  if (frontDoorPackage === undefined) return ONE_PACKAGE_LAYOUT;
  const read = readFrontDoorPackage(frontDoorPackage);
  if (read.ok) return read.layout;
  throw new CliError(
    "invalid_front_door_package",
    read.problem,
    `pass ${FRONT_DOOR_PACKAGE_OPTION} packages/NAME with one new folder name that is not test-support or repository-checks, or leave the option out for one package`,
    2,
    true,
  );
}

export function readStampLayout(layout: unknown): FrontDoorPackageRead {
  if (layout === undefined) return { ok: true, layout: ONE_PACKAGE_LAYOUT };
  const fields = new Map<string, unknown>(
    typeof layout === "object" && layout !== null ? Object.entries(layout) : [],
  );
  const folder = fields.get("frontDoorPackage");
  if (fields.get("kind") !== "workspace" || typeof folder !== "string")
    return refused(
      'layout is not {"kind": "workspace", "frontDoorPackage": "packages/NAME"}',
    );
  return readFrontDoorPackage(folder);
}
