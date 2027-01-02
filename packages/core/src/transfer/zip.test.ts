import { expect, it } from "vitest";
import { openZip, writeZip } from "./zip.js";

it("lists what is in an archive without unpacking it, and reads only as much of a file as is asked for", async () => {
  const files = openZip(writeZip([{ path: "notes/회의.txt", bytes: Buffer.from("금요일 출시") }, { path: "zeros.bin", bytes: Buffer.alloc(3_000_000) }]));
  expect(files.map(({ path, size }) => [path, size])).toEqual([["notes/회의.txt", 16], ["zeros.bin", 3_000_000]]);
  expect(await files[0]!.read(1000)).toEqual({ bytes: Buffer.from("금요일 출시"), whole: true });
  const start = await files[1]!.read(1000);
  expect(start.bytes).toHaveLength(1000); expect(start.whole).toBe(false);
});

it("does not believe an archive about how large a file is", async () => {
  const bytes = writeZip([{ path: "a.txt", bytes: Buffer.alloc(500_000, 65) }]), at = bytes.indexOf(Buffer.from("PK\x01\x02", "latin1"));
  bytes.writeUInt32LE(10, at + 24);
  const [file] = openZip(bytes);
  expect(file!.size).toBe(10); expect(await file!.read(2000)).toMatchObject({ whole: false, bytes: { length: 2000 } });
});

it("reads a name that leads out of the folder as a name only, and says of a broken one that it is damaged", async () => {
  const bytes = writeZip([{ path: "aa/bb/passwd", bytes: Buffer.from("x".repeat(100)) }]), away = Buffer.from(bytes.toString("latin1").replaceAll("aa/bb/passwd", "../../passwd"), "latin1");
  expect(openZip(away).map(({ path }) => path)).toEqual(["../../passwd"]);
  const broken = Buffer.from(bytes); broken.fill(0xff, 42, 48);
  await expect(openZip(broken)[0]!.read(1000)).rejects.toThrow();
  expect(() => openZip(Buffer.from("PK\x03\x04 and nothing else", "latin1"))).toThrow();
});
