import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * For tests. A stand-in for a program like `claude` is a script whose first line names the program that runs it, `#!${process.execPath}`.
 * Windows does not know that line and starts only an `.exe`, so there each script gets a small one beside it with its name. That one starts
 * what the line names, with everything that it was given itself. It reads the script anew each time, so a test may write another one over it.
 */
const windows = process.platform === "win32", temporary = tmpdir();
/** What stands behind the name of a program that was found on the PATH. Windows takes it from its own list, where it is in capitals. */
export const ending = windows ? /\.exe(?=;|$)/i.exec(process.env.PATHEXT ?? "")?.[0] ?? ".EXE" : "";

/** Makes a program of the script at `path`, and writes it first if it is given. Gives the path at which the program is found. */
export function runnable(path, script) {
  if (script !== undefined) writeFileSync(path, script);
  if (!windows) chmodSync(path, 0o755);
  // One that runs at the moment cannot be written over, and the script counts anyway. Otherwise it is a new program for whoever looks.
  else try {
    copyFileSync(launcher(), `${path}.exe`);
    // Windows gives a copy the time of its original.
    utimesSync(`${path}.exe`, new Date(), new Date());
  } catch (error) { if (error.code !== "EBUSY" || !existsSync(`${path}.exe`)) throw error; }
  return path + ending;
}

/** A program that is there, and that the system cannot start. */
export function unstartable(path) {
  const program = path + (windows ? ".exe" : ""), put = () => writeFileSync(program, "#!/nowhere/interpreter\n", { mode: 0o755 });
  // Windows lets go of a program a moment after it has ended, and the test may have its answer before that.
  for (let left = windows ? 50 : 0; ; left--) try { put(); break; } catch (error) {
    if (!left || error.code !== "EBUSY" && error.code !== "EPERM") throw error;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  if (!windows) chmodSync(path, 0o755);
  return path + ending;
}

/** Takes away what `runnable` has made, by the path that it gave. */
export function removeProgram(program) {
  rmSync(program, { maxRetries: 10 });
  if (windows) rmSync(program.slice(0, -ending.length));
}

/** The `.exe`, compiled once for each version of its source with the compiler that is a part of every Windows. */
function launcher() {
  const source = join(import.meta.dirname, "stand-in.cs");
  const file = join(temporary, `stand-in-${createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 16)}.exe`);
  if (existsSync(file)) return file;
  const compiler = ["Framework64", "Framework"].map((folder) => join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", folder, "v4.0.30319", "csc.exe")).find(existsSync);
  if (!compiler) throw new Error("The tests need the C# compiler of the .NET Framework 4, which is a part of Windows.");
  // Test files run side by side, and the first one that is done wins.
  const own = `${file}.${process.pid}.exe`;
  execFileSync(compiler, ["/nologo", "/target:exe", "/reference:System.Core.dll", `/out:${own}`, source], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  try { renameSync(own, file); } catch (error) { if (!existsSync(file)) throw error; rmSync(own, { force: true, maxRetries: 10 }); }
  return file;
}
