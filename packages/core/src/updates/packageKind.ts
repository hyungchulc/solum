import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LINUX_PACKAGES, type LinuxPackage } from "./updateCheck.js";

/** Written by scripts/build-linux-package.mjs, with another word in each kind of package. */
export const PACKAGE_KIND_FILE = "package-kind";

/**
 * How this Solum was installed. `folder` is the one in which the package has `runtime` and `daemon`. Not the variable
 * `APPIMAGE`: every program that an AppImage starts gets it too, also a Solum from a .deb. Without the file, as in a build
 * from the source, or with anything else in it, nobody knows, and then nothing may be guessed.
 */
export function installedPackage(folder: string): LinuxPackage | undefined {
  const path = join(folder, PACKAGE_KIND_FILE);
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 16) return undefined;
    const text = readFileSync(path, "utf8");
    return LINUX_PACKAGES.find((kind) => text === `${kind}\n`);
  } catch { return undefined; }
}
