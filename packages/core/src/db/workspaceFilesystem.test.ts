import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { filesystemFromMountTable, workspaceDatabaseLinks, workspaceFilesystem } from "./workspaceFilesystem.js";

const local = { type: 0xef53 };
const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("workspaceFilesystem", () => {
  it("recognizes macOS sync folders, including symlinks that lead into them", () => {
    const mac = { platform: "darwin" as const, homedir: "/Users/me", realpath: (p: string) => p, statfs: () => local };
    expect(workspaceFilesystem("/Users/me/Library/Mobile Documents/com~apple~CloudDocs/notes", mac)).toEqual({ kind: "synced", reason: "iCloud Drive" });
    expect(workspaceFilesystem("/Users/me/Library/CloudStorage/OneDrive-Personal/solum", mac)).toEqual({ kind: "synced", reason: "OneDrive (CloudStorage)" });
    expect(workspaceFilesystem("/Users/me/Library/CloudStorage/OneDrive - Acme Ltd/solum", mac)).toEqual({ kind: "synced", reason: "OneDrive (CloudStorage)" });
    expect(workspaceFilesystem("/Users/me/Library/CloudStorage/OneDriveCommercial/solum", mac)).toEqual({ kind: "synced", reason: "OneDrive (CloudStorage)" });
    expect(workspaceFilesystem("/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/solum", mac)).toEqual({ kind: "synced", reason: "Google Drive (CloudStorage)" });
    expect(workspaceFilesystem("/Users/me/Dropbox/solum", mac)).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("/Users/me/Dropbox (Business)/solum", mac)).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("/Users/me/OneDrive - Acme/solum", mac)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("/Users/me/OneDrive-Acme/solum", mac)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("/Users/me/Google Drive/solum", mac)).toEqual({ kind: "synced", reason: "Google Drive" });
    // The path looks local, but its real path is in Dropbox.
    expect(workspaceFilesystem("/Users/me/dev/solum", { ...mac, realpath: () => "/Users/me/Dropbox/solum" })).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("/Users/me/notes/solum", mac)).toEqual({ kind: "local", reason: "local filesystem" });
  });

  it("recognizes Linux sync folders and GVFS mounts", () => {
    const linux = { platform: "linux" as const, homedir: "/home/me", env: { XDG_RUNTIME_DIR: "/run/user/1000" }, realpath: (p: string) => p, statfs: () => local };
    expect(workspaceFilesystem("/home/me/Dropbox/solum", linux)).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("/home/me/OneDrive/solum", linux)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("/home/me/OneDrive - Acme/solum", linux)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("/home/me/Google Drive/solum", linux)).toEqual({ kind: "synced", reason: "Google Drive" });
    expect(workspaceFilesystem("/run/user/1000/gvfs/smb-share:server=nas,share=notes/solum", linux)).toEqual({ kind: "network", reason: "GVFS mount" });
    expect(workspaceFilesystem("/home/me/work/solum", linux)).toEqual({ kind: "local", reason: "local filesystem" });
  });

  it("classifies NFS, SMB/CIFS, FUSE, 9p and other network magic values as network, and only known local types as local", () => {
    const linux = { platform: "linux" as const, homedir: "/home/me", env: {}, realpath: (p: string) => p };
    const cases: [number | bigint, string][] = [
      [0x6969, "NFS mount"], [0x6e667364, "NFS mount"],
      [0xfe534d42, "SMB/CIFS mount"], [0xff534d42, "SMB/CIFS mount"], [0x517b, "SMB mount"],
      [0x65735546, "FUSE mount"], [0x01021997, "9p mount"], [0x564c, "NCP mount"],
      [BigInt(0x6969), "NFS mount"], [-(4294967296 - 0xfe534d42), "SMB/CIFS mount"],
    ];
    for (const [type, reason] of cases) {
      expect(workspaceFilesystem("/mnt/share/solum", { ...linux, statfs: () => ({ type }) }), String(type)).toEqual({ kind: "network", reason });
    }
    for (const type of [0xef53, 0x01021994, 0x58465342, 0x9123683e]) {
      expect(workspaceFilesystem("/mnt/local/solum", { ...linux, statfs: () => ({ type }) }), String(type)).toEqual({ kind: "local", reason: "local filesystem" });
    }
    // Anything that is not a known local or network type is unknown, never local: 0, an invented type, invalid values.
    for (const type of [0, 0x12345678, 0xdeadbeef, NaN, Infinity, -1]) {
      const result = workspaceFilesystem("/mnt/odd/solum", { ...linux, statfs: () => ({ type }) });
      expect(result.kind, String(type)).toBe("unknown");
      expect(result.reason).toMatch(/unrecognized|could not be read/);
    }
    expect(workspaceFilesystem("/mnt/unknown/solum", { ...linux, statfs: () => { throw new Error("no statfs"); } })).toEqual({ kind: "unknown", reason: "filesystem type could not be read" });
    expect(workspaceFilesystem("/mnt/unknown/solum", { ...linux, statfs: () => undefined })).toEqual({ kind: "unknown", reason: "filesystem type could not be read" });
    // A path called Dropbox on an NFS mount is a network workspace, not a synced one.
    expect(workspaceFilesystem("/home/me/Dropbox/solum", { ...linux, statfs: () => ({ type: 0x6969 }) })).toEqual({ kind: "network", reason: "NFS mount" });
    // A symlinked path resolved into a synced folder, where the mount itself is NFS.
    expect(workspaceFilesystem("/home/me/dev/solum", { ...linux, realpath: () => "/home/me/Dropbox/solum", statfs: () => ({ type: 0x6969 }) }))
      .toEqual({ kind: "network", reason: "NFS mount" });
  });

  it("reads the macOS mount table: network mounts win over sync-folder names, unknown types stay unknown", () => {
    const mounts = [
      "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
      "devfs on /dev (devfs, local, nobrowse)",
      "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
      "map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)",
      "//me@nas/notes on /Volumes/notes (smbfs, nodev, nosuid, mounted by me)",
      "nas:/export on /Volumes/nfs (nfs, nodev, nosuid, mounted by me)",
      "weird on /Volumes/weird (weirdfs, nodev)",
      "/dev/disk4s1 on /Volumes/My Disk (exfat, local, nodev)",
    ].join("\n");
    expect(filesystemFromMountTable(mounts, "/Volumes/My Disk/solum")).toEqual({ type: "exfat", local: true });
    expect(filesystemFromMountTable(mounts, "/Users/me/Library/CloudStorage/OneDrive/solum")).toEqual({ type: "apfs", local: true });
    expect(filesystemFromMountTable(mounts, "/Volumes/notes/solum")).toEqual({ type: "smbfs" });
    expect(filesystemFromMountTable(mounts, "/Volumes/other/solum")).toEqual({ type: "apfs", local: true });

    const mac = { platform: "darwin" as const, homedir: "/Users/me", realpath: (p: string) => p, fsTypeName: () => mounts };
    expect(workspaceFilesystem("/Users/me/notes/solum", mac)).toEqual({ kind: "local", reason: "local filesystem (apfs)" });
    expect(workspaceFilesystem("/Volumes/notes/solum", mac)).toEqual({ kind: "network", reason: "SMBFS mount" });
    expect(workspaceFilesystem("/Volumes/nfs/solum", mac)).toEqual({ kind: "network", reason: "NFS mount" });
    expect(workspaceFilesystem("/Volumes/weird/solum", mac)).toEqual({ kind: "unknown", reason: "unrecognized filesystem type \"weirdfs\"" });
    // A Dropbox-named folder that is an SMB mount is network, not synced; one on the local APFS disk is synced.
    expect(workspaceFilesystem("/Volumes/notes/Dropbox/solum", mac)).toEqual({ kind: "network", reason: "SMBFS mount" });
    expect(workspaceFilesystem("/Users/me/Dropbox/solum", mac)).toEqual({ kind: "synced", reason: "Dropbox" });
    // No mount table: unknown, not local.
    expect(workspaceFilesystem("/Users/me/notes/solum", { ...mac, fsTypeName: () => undefined })).toEqual({ kind: "unknown", reason: "filesystem type could not be read" });
  });

  it("uses the real statfs for an ordinary local folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-filesystem-"));
    tempDirs.push(dir);
    expect(workspaceFilesystem(dir).kind).toBe("local");
  });

  it("classifies Windows UNC paths, OneDrive/Dropbox folders and mapped network drives, with network evidence first", () => {
    const win = { platform: "win32" as const, homedir: "C:\\Users\\me", env: { OneDrive: "D:\\OneDrive - Acme" }, realpath: (p: string) => p, driveType: () => "fixed" as const };
    expect(workspaceFilesystem("\\\\nas\\share\\solum", win)).toEqual({ kind: "network", reason: "UNC path" });
    expect(workspaceFilesystem("\\\\?\\UNC\\nas\\share\\solum", win)).toEqual({ kind: "network", reason: "UNC path" });
    expect(workspaceFilesystem("D:\\OneDrive - Acme\\solum", win)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("C:\\Users\\me\\OneDrive\\solum", win)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("C:\\Users\\me\\OneDrive - Contoso\\solum", win)).toEqual({ kind: "synced", reason: "OneDrive" });
    expect(workspaceFilesystem("C:\\Users\\me\\Dropbox\\solum", win)).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("C:\\Users\\me\\Dropbox (Acme)\\solum", win)).toEqual({ kind: "synced", reason: "Dropbox" });
    expect(workspaceFilesystem("C:\\Users\\me\\Google Drive\\solum", win)).toEqual({ kind: "synced", reason: "Google Drive" });
    expect(workspaceFilesystem("Z:\\solum", { ...win, driveType: () => "remote" })).toEqual({ kind: "network", reason: "mapped network drive" });
    // A mapped remote drive whose path runs through a OneDrive folder is still a network workspace.
    expect(workspaceFilesystem("D:\\OneDrive - Acme\\solum", { ...win, driveType: () => "remote" })).toEqual({ kind: "network", reason: "mapped network drive" });
    expect(workspaceFilesystem("C:\\Users\\me\\notes", { ...win, statfs: () => local })).toEqual({ kind: "local", reason: "local filesystem" });
    expect(workspaceFilesystem("C:\\Users\\me\\notes", { ...win, statfs: () => ({ type: 0 }) })).toEqual({ kind: "local", reason: "local filesystem" });
    // When Windows cannot say what the drive is and the filesystem type is unknown, it is unknown, not local.
    expect(workspaceFilesystem("C:\\Users\\me\\notes", { ...win, driveType: () => undefined, statfs: () => ({ type: 0 }) }).kind).toBe("unknown");
    expect(workspaceFilesystem("C:\\Users\\me\\notes", { ...win, driveType: () => "removable", statfs: () => ({ type: 0 }) })).toEqual({ kind: "local", reason: "local filesystem" });
    // A mapped drive whose real path resolves to UNC is caught too.
    expect(workspaceFilesystem("Z:\\solum", { ...win, realpath: () => "\\\\nas\\share\\solum" })).toEqual({ kind: "network", reason: "UNC path" });
  });

  it("finds database and sidecar files that are symbolic links without following them", () => {
    const dir = mkdtempSync(join(tmpdir(), "solum-filesystem-links-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "solum.db"), "not a database");
    expect(workspaceDatabaseLinks(dir)).toEqual([]);
    symlinkSync(join(dir, "elsewhere.db"), join(dir, "solum.db-wal"));
    rmSync(join(dir, "solum.db"));
    symlinkSync(join(dir, "elsewhere.db"), join(dir, "solum.db"));
    expect(workspaceDatabaseLinks(dir)).toEqual(["solum.db", "solum.db-wal"]);
  });
});
