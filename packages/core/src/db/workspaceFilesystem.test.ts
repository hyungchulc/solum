import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { workspaceFilesystem } from "./workspaceFilesystem.js";

const local = { type: 0xef53 };
const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("workspaceFilesystem", () => {
  it("recognizes macOS sync folders, including symlinks that lead into them", () => {
    const mac = { platform: "darwin" as const, homedir: "/Users/me", realpath: (p: string) => p, statfs: () => local };
    expect(workspaceFilesystem("/Users/me/Library/Mobile Documents/com~apple~CloudDocs/notes", mac)).toEqual({ kind: "synced", reason: "iCloud Drive" });
    expect(workspaceFilesystem("/Users/me/Library/CloudStorage/OneDrive-Personal/solum", mac)).toEqual({ kind: "synced", reason: "OneDrive (CloudStorage)" });
    expect(workspaceFilesystem("/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/solum", mac)).toEqual({ kind: "synced", reason: "Google Drive (CloudStorage)" });
    expect(workspaceFilesystem("/Users/me/Dropbox/solum", mac)).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("/Users/me/OneDrive - Acme/solum", mac)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("/Users/me/Google Drive/solum", mac)).toEqual({ kind: "synced", reason: "Google Drive" });
    // The path looks local, but its real path is in Dropbox.
    expect(workspaceFilesystem("/Users/me/dev/solum", { ...mac, realpath: () => "/Users/me/Dropbox/solum" })).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("/Users/me/notes/solum", mac)).toEqual({ kind: "local", reason: "local filesystem" });
  });

  it("recognizes Linux sync folders and GVFS mounts", () => {
    const linux = { platform: "linux" as const, homedir: "/home/me", env: { XDG_RUNTIME_DIR: "/run/user/1000" }, realpath: (p: string) => p, statfs: () => local };
    expect(workspaceFilesystem("/home/me/Dropbox/solum", linux)).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("/home/me/OneDrive/solum", linux)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("/home/me/Google Drive/solum", linux)).toEqual({ kind: "synced", reason: "Google Drive" });
    expect(workspaceFilesystem("/run/user/1000/gvfs/smb-share:server=nas,share=notes/solum", linux)).toEqual({ kind: "network", reason: "GVFS mount" });
    expect(workspaceFilesystem("/home/me/work/solum", linux)).toEqual({ kind: "local", reason: "local filesystem" });
  });

  it("classifies NFS, SMB/CIFS, FUSE, 9p and other network magic values as network", () => {
    const linux = { platform: "linux" as const, homedir: "/home/me", env: {}, realpath: (p: string) => p };
    const cases: [number | bigint, string][] = [
      [0x6969, "NFS mount"], [0x6e667364, "NFS mount"],
      [0xfe534d42, "SMB/CIFS mount"], [0xff534d42, "SMB/CIFS mount"], [0x517b, "SMB mount"],
      [0x65735546, "FUSE mount"], [0x01021997, "9p mount"], [0x564c, "NCP mount"],
      [BigInt(0x6969), "NFS mount"], [-(4294967296 - 0xfe534d42), "SMB/CIFS mount"],
    ];
    for (const [type, reason] of cases) {
      expect(workspaceFilesystem("/mnt/share/solum", { ...linux, statfs: () => ({ type }) })).toEqual({ kind: "network", reason });
    }
    expect(workspaceFilesystem("/mnt/local/solum", { ...linux, statfs: () => ({ type: 0xef53 }) })).toEqual({ kind: "local", reason: "local filesystem" });
    expect(workspaceFilesystem("/mnt/unknown/solum", { ...linux, statfs: () => { throw new Error("no statfs"); } })).toEqual({ kind: "unknown", reason: "filesystem type could not be read" });
  });

  it("uses the real statfs for an ordinary local folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-filesystem-"));
    tempDirs.push(dir);
    expect(workspaceFilesystem(dir).kind).toBe("local");
  });

  it("classifies Windows UNC paths, OneDrive/Dropbox folders and mapped network drives", () => {
    const win = { platform: "win32" as const, homedir: "C:\\Users\\me", env: { OneDrive: "D:\\OneDrive - Acme" }, realpath: (p: string) => p, driveType: () => "fixed" as const };
    expect(workspaceFilesystem("\\\\nas\\share\\solum", win)).toEqual({ kind: "network", reason: "UNC path" });
    expect(workspaceFilesystem("\\\\?\\UNC\\nas\\share\\solum", win)).toEqual({ kind: "network", reason: "UNC path" });
    expect(workspaceFilesystem("D:\\OneDrive - Acme\\solum", win)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("C:\\Users\\me\\OneDrive\\solum", win)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("C:\\Users\\me\\Dropbox\\solum", win)).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("C:\\Users\\me\\Google Drive\\solum", win)).toEqual({ kind: "synced", reason: "Google Drive" });
    expect(workspaceFilesystem("Z:\\solum", { ...win, driveType: () => "remote" })).toEqual({ kind: "network", reason: "mapped network drive" });
    expect(workspaceFilesystem("C:\\Users\\me\\notes", { ...win, statfs: () => local })).toEqual({ kind: "local", reason: "local filesystem" });
    // A mapped drive whose real path resolves to UNC is caught too.
    expect(workspaceFilesystem("Z:\\solum", { ...win, realpath: () => "\\\\nas\\share\\solum" })).toEqual({ kind: "network", reason: "UNC path" });
  });
});
