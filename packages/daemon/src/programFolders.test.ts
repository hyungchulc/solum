import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findExecutable } from "@solum/core";
import { withProgramFolders } from "./programFolders.js";

let home: string, given: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "solum-folders-")));
  // As managed_cli_path in the app makes it.
  given = [join(home, "usr/bin"), join(home, ".local/bin"), join(home, ".cargo/bin")].join(delimiter);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

const put = (path: string, text = "") => { const file = join(home, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
/** Nothing here is ever started. */
const program = (path: string) => { const file = put(path); chmodSync(file, 0o755); return file; };
const added = () => withProgramFolders(given, home).slice(given.length + 1).split(delimiter).filter(Boolean).map((folder) => folder.slice(home.length + 1));

it("finds programs where nvm, fnm, asdf and the others put them, which the app from the Dock did not", async () => {
  const places = [
    ".nvm/versions/node/v22.11.0/bin", "Library/Application Support/fnm/aliases/default/bin", ".asdf/shims", ".volta/bin", ".bun/bin", "Library/pnpm", ".local/share/mise/shims", ".npm-global/bin",
  ];
  // The default of fnm is a link to one of its versions.
  mkdirSync(join(home, "Library/Application Support/fnm/aliases"), { recursive: true }); mkdirSync(join(home, "installation"));
  symlinkSync(join(home, "installation"), join(home, "Library/Application Support/fnm/aliases/default"));
  for (const [index, place] of places.entries()) program(`${place}/made-up-${index}`);
  vi.stubEnv("PATH", given);
  for (const index of places.keys()) expect(await findExecutable(`made-up-${index}`)).toBeUndefined();
  vi.stubEnv("PATH", withProgramFolders(given, home));
  for (const [index, place] of places.entries()) expect(await findExecutable(`made-up-${index}`)).toBe(join(home, place, `made-up-${index}`));
});

it("keeps the order that was there, adds only folders that are there, and nothing twice", () => {
  expect(withProgramFolders(given, home)).toBe(given);
  expect(withProgramFolders(undefined, home)).toBe("");
  mkdirSync(join(home, ".bun/bin"), { recursive: true });
  put(".volta/bin", "a file");
  const once = withProgramFolders(given, home);
  expect(once).toBe([given, join(home, ".bun/bin")].join(delimiter));
  expect(withProgramFolders(once, home)).toBe(once);
});

describe("with nvm", () => {
  beforeEach(() => { for (const version of ["v9.11.2", "v20.18.0", "v22.2.0", "v22.11.0", "v24.1.0", "system"]) mkdirSync(join(home, ".nvm/versions/node", version, "bin"), { recursive: true }); });
  const chosen = () => added().map((folder) => /node\/(.*)\/bin$/.exec(folder)?.[1]);

  it.each([
    ["22", "v22.11.0"], ["v22.2.0", "v22.2.0"], ["22.2", "v22.2.0"], ["20\n", "v20.18.0"],
    // Not installed, or a word for "the newest".
    ["2", "v24.1.0"], ["18", "v24.1.0"], ["node", "v24.1.0"], ["", "v24.1.0"], ["../../../etc", "v24.1.0"],
  ])("takes the version that the default %j stands for", (word, version) => {
    put(".nvm/alias/default", word);
    expect(chosen()).toEqual([version]);
  });

  it("follows a default from one name to the next, and does not run in a circle", () => {
    put(".nvm/alias/default", "lts/*"); put(".nvm/alias/lts/*", "lts/iron"); put(".nvm/alias/lts/iron", "v20.18.0");
    expect(chosen()).toEqual(["v20.18.0"]);
    put(".nvm/alias/lts/iron", "lts/*");
    expect(chosen()).toEqual(["v24.1.0"]);
  });

  it("adds nothing without a version", () => {
    rmSync(join(home, ".nvm/versions"), { recursive: true });
    expect(added()).toEqual([]);
  });
});
