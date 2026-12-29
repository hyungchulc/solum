import { describe, expect, it } from "vitest";
import { decodeBundleBase64 } from "./base64.js";
import { TransferError } from "./zip.js";

const encoded = (text: string) => Buffer.from(text).toString("base64");

describe("the Base64 of a chosen import file", () => {
  it("decodes canonical Base64 with padding or without it, and what a browser puts around it", () => {
    const hello = "Hello", canonical = encoded(hello);
    for (const value of [canonical, canonical.replace(/=+$/, ""), `data:text/markdown;base64,${canonical}`, ` ${canonical.slice(0, 4)}\n${canonical.slice(4)} \t`]) {
      expect(Buffer.from(decodeBundleBase64(value, "note.md")).toString(), value).toBe(hello);
    }
    expect(Buffer.from(decodeBundleBase64(encoded("한글"), "korean.md")).toString()).toBe("한글");
    expect(decodeBundleBase64("", "empty.md")).toHaveLength(0);
  });

  it("refuses what Buffer.from would silently drop or round", () => {
    // Buffer.from accepts each of these: it drops characters outside the alphabet, ignores misplaced padding and rounds unused bits.
    for (const value of ["SGVsbG9=", "SGVs!bG8=", "SGVsbG8==", "SGVsbG8===", "SGVsbG8=x", "SGVs=bG8=", "AA=", "AAAA=", "AB==", "AAB=", "A", "====", "="]) {
      expect(() => decodeBundleBase64(value, "note.md"), value).toThrow(TransferError);
      expect(() => decodeBundleBase64(value, "note.md"), value).toThrow("This file is not valid base64: note.md");
    }
  });
});
