import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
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
  let file: number;
  try { file = openSync(join(folder, PACKAGE_KIND_FILE), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return undefined; }
  try {
    const info = fstatSync(file);
    if (!info.isFile() || info.size > 16) return undefined;
    const text = readFileSync(file, "utf8");
    return LINUX_PACKAGES.find((kind) => text === `${kind}\n`);
  } catch { return undefined; } finally { closeSync(file); }
}
