import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installedPackage, PACKAGE_KIND_FILE } from "./packageKind.js";

let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "solum-kind-")); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); });
const file = () => join(folder, PACKAGE_KIND_FILE);

it("knows each kind by the file in the package", () => {
  for (const kind of ["appimage", "deb", "rpm"]) {
    writeFileSync(file(), `${kind}\n`);
    expect(installedPackage(folder)).toBe(kind);
  }
});

it("does not guess when the file is missing or is something else", () => {
  // Solum from a .deb, started by a program that is an AppImage.
  vi.stubEnv("APPIMAGE", "/opt/Another.AppImage");
  expect(installedPackage(folder)).toBeUndefined();
  for (const text of ["", "deb", "DEB\n", "deb\nrpm\n", "snap\n", `deb\n${" ".repeat(5000)}`]) {
    writeFileSync(file(), text);
    expect(installedPackage(folder)).toBeUndefined();
  }
  rmSync(file());
  mkdirSync(file());
  expect(installedPackage(folder)).toBeUndefined();
});

it.skipIf(process.platform === "win32")("does not follow a link", () => {
  writeFileSync(join(folder, "elsewhere"), "deb\n");
  symlinkSync(join(folder, "elsewhere"), file());
  expect(installedPackage(folder)).toBeUndefined();
});
