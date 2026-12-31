import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findExecutable } from "@solum/core";
import { folderWord, withProgramFolders } from "./programFolders.js";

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

// These are folders of macOS and Linux, and a program there has no ending.
it.skipIf(process.platform === "win32")("finds programs where nvm, fnm, asdf and the others put them, which the app from the Dock did not", async () => {
  const places = [
    ".nvm/versions/node/v22.11.0/bin", "Library/Application Support/fnm/aliases/default/bin", ".asdf/shims", ".volta/bin", ".bun/bin", "Library/pnpm", ".local/share/pnpm", ".local/share/mise/shims", ".npm-global/bin",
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

it.skipIf(process.platform === "win32")("finds what pip has put into the folder of the user on a Mac, the newest Python first", async () => {
  for (const version of ["3.9", "3.14", "3.12"]) program(`Library/Python/${version}/bin/made-up`);
  for (const other of ["2.7", "3.x", "4.0"]) program(`Library/Python/${other}/bin/made-up`);
  expect(added()).toEqual(["3.14", "3.12", "3.9"].map((version) => `Library/Python/${version}/bin`));
  vi.stubEnv("PATH", withProgramFolders(given, home));
  const found = await findExecutable("made-up");
  expect(found).toBe(join(home, "Library/Python/3.14/bin/made-up")); expect(folderWord(found!, home)).toBe("~/Library/Python/3.14/bin");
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

// The nvm for Windows is another program, with other folders.
describe.skipIf(process.platform === "win32")("with nvm", () => {
  beforeEach(() => { for (const version of ["v9.11.2", "v20.18.0", "v22.2.0", "v22.11.0", "v24.1.0", "system"]) mkdirSync(join(home, ".nvm/versions/node", version, "bin"), { recursive: true }); });
  const chosen = () => added().map((folder) => /node\/(.*)\/bin$/.exec(folder)?.[1]);

  it.each([
    ["22", "v22.11.0"], ["v22.2.0", "v22.2.0"], ["22.2", "v22.2.0"], ["20\n", "v20.18.0"],
    // Only the absent/empty default and explicit newest aliases choose the newest.
    ["node", "v24.1.0"], ["stable", "v24.1.0"], ["", "v24.1.0"],
  ])("takes the version that the default %j stands for", (word, version) => {
    put(".nvm/alias/default", word);
    expect(chosen()).toEqual([version]);
  });

  it("follows a default from one name to the next, and does not run in a circle", () => {
    put(".nvm/alias/default", "lts/*"); put(".nvm/alias/lts/*", "lts/iron"); put(".nvm/alias/lts/iron", "v20.18.0");
    expect(chosen()).toEqual(["v20.18.0"]);
    put(".nvm/alias/lts/iron", "lts/*");
    expect(chosen()).toEqual([]);
  });

  it.each(["system", "2", "18", "v22.12.0", "../../../etc", "lts/missing", "nonsense"])("does not replace explicit default %j with another version", (word) => {
    put(".nvm/alias/default", word);
    expect(chosen()).toEqual([]);
  });

  it("still uses newest when there is no default file", () => {
    expect(chosen()).toEqual(["v24.1.0"]);
  });

  it("does not replace a system default with a second nvm root", () => {
    put(".nvm/alias/default", "system");
    mkdirSync(join(home, ".config/nvm/versions/node/v26.1.0/bin"), { recursive: true });
    expect(chosen()).toEqual([]);
  });

  it("refuses oversized aliases instead of falling back", () => {
    put(".nvm/alias/default", "node".padEnd(4097, " "));
    expect(chosen()).toEqual([]);
    put(".nvm/alias/default", "node".padEnd(4096, " "));
    expect(chosen()).toEqual(["v24.1.0"]);
  });

  it("does not read alias links or non-regular alias files", () => {
    const alias = join(home, ".nvm/alias/default");
    const other = realpathSync(mkdtempSync(join(tmpdir(), "solum-alias-outside-")));
    try {
      mkdirSync(dirname(alias));
      const outside = join(other, "version");
      writeFileSync(outside, "20");
      symlinkSync(outside, alias);
      expect(chosen()).toEqual([]);
      rmSync(alias);
      const inside = put("alias-fixture", "20");
      symlinkSync(inside, alias);
      expect(chosen()).toEqual([]);
      rmSync(alias);
      linkSync(outside, alias);
      expect(chosen()).toEqual([]);
      rmSync(alias);
      execFileSync("/usr/bin/mkfifo", [alias]);
      expect(chosen()).toEqual([]);
      rmSync(alias);
      mkdirSync(alias);
      expect(chosen()).toEqual([]);
    } finally { rmSync(other, { recursive: true, force: true }); }
  });

  it("rejects alias parents escaping the nvm root", () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "solum-alias-parent-")));
    try {
      writeFileSync(join(outside, "default"), "20");
      symlinkSync(outside, join(home, ".nvm/alias"));
      expect(chosen()).toEqual([]);
      rmSync(join(home, ".nvm/alias"));
      const inside = join(home, ".nvm/aliases-fixture");
      mkdirSync(inside); writeFileSync(join(inside, "default"), "20");
      symlinkSync(inside, join(home, ".nvm/alias"));
      expect(chosen()).toEqual([]);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it("ignores missing bin directories without selecting a nonexistent version", () => {
    mkdirSync(join(home, ".nvm/versions/node/v26.0.0"), { recursive: true });
    put(".nvm/alias/default", "26");
    expect(chosen()).toEqual([]);
    put(".nvm/alias/default", "node");
    expect(chosen()).toEqual(["v24.1.0"]);
  });

  it("adds nothing without a version", () => {
    rmSync(join(home, ".nvm/versions"), { recursive: true });
    expect(added()).toEqual([]);
  });
});

// These are folders of macOS and Linux.
it.skipIf(process.platform === "win32")("skips outside-home install links and canonical duplicates but keeps trusted PATH order", () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "solum-install-outside-")));
  try {
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    mkdirSync(join(home, ".bun"), { recursive: true });
    mkdirSync(join(home, ".volta"), { recursive: true });
    symlinkSync(outside, join(home, ".volta/bin"));
    symlinkSync(join(home, ".local/bin"), join(home, ".bun/bin"));
    expect(withProgramFolders(given, home)).toBe(given);
    expect(withProgramFolders(given, "relative")).toBe(given);
    expect(withProgramFolders(given, home + delimiter + "other")).toBe(given);
  } finally { rmSync(outside, { recursive: true, force: true }); }
});
