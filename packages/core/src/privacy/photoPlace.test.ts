import { describe, expect, it } from "vitest";
import { placeIn, withoutPlace } from "./photoPlace.js";

/** Pictures of 8 by 8 points from real encoders (libjpeg, libpng, libwebp and libavif by Pillow). Each lies on its side and has a made-up place in Exif, in XMP and in a comment or a text where there is one. */
const PHOTOS = {
  jpeg: "/9j/4AAQSkZJRgABAQAAAQABAAD/4QB4RXhpZgAATU0AKgAAAAgAAwEOAAIAAAAHAAAAMgESAAMAAAABAAYAAIglAAQAAAABAAAAOgAAAABTRUNSRVQAAAACAAEAAgAAAAJOAAAAAAIABQAAAAMAAABYAAAAAAAAADsAAAABAAAAEwAAAAEAAAAtAAAAAf/hAHpodHRwOi8vbnMuYWRvYmUuY29tL3hhcC8xLjAvADx4OnhtcG1ldGEgeG1sbnM6eD0iYWRvYmU6bnM6bWV0YS8iPjxleGlmOkdQU0xhdGl0dWRlPlNFQ1JFVDwvZXhpZjpHUFNMYXRpdHVkZT48L3g6eG1wbWV0YT7//gAIU0VDUkVU/9sAQwAQCwwODAoQDg0OEhEQExgoGhgWFhgxIyUdKDozPTw5Mzg3QEhcTkBEV0U3OFBtUVdfYmdoZz5NcXlwZHhcZWdj/9sAQwEREhIYFRgvGhovY0I4QmNjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj/8AAEQgACAAIAwEiAAIRAQMRAf/EABUAAQEAAAAAAAAAAAAAAAAAAAAE/8QAGBABAAMBAAAAAAAAAAAAAAAAAAQFIjH/xAAVAQEBAAAAAAAAAAAAAAAAAAACBP/EABsRAAIBBQAAAAAAAAAAAAAAAAMEAAESEyEx/9oADAMBAAIRAxEAPwCSBScyAnKwS7saLRcNNz//2Q==",
  png: "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAD3RFWHRMb2NhdGlvbgBTRUNSRVTfKjvzAAAAcWlUWHRYTUw6Y29tLmFkb2JlLnhtcAAAAAAAPHg6eG1wbWV0YSB4bWxuczp4PSJhZG9iZTpuczptZXRhLyI+PGV4aWY6R1BTTGF0aXR1ZGU+U0VDUkVUPC9leGlmOkdQU0xhdGl0dWRlPjwveDp4bXBtZXRhPgkmv74AAABwZVhJZk1NACoAAAAIAAMBDgACAAAABwAAADIBEgADAAAAAQAGAACIJQAEAAAAAQAAADoAAAAAU0VDUkVUAAAAAgABAAIAAAACTgAAAAACAAUAAAADAAAAWAAAAAAAAAA7AAAAAQAAABMAAAABAAAALQAAAAHQo6wHAAAAGUlEQVR4nGNkYKiQY2DARCwMcgxYweCUAABSsQI68xOQ5gAAAABJRU5ErkJggg==",
  webp: "UklGRigBAABXRUJQVlA4WAoAAAAMAAAABwAABwAAVlA4IC4AAACwAQCdASoIAAgABUB8JbACdAEOuwSAAP7c78YJtJDw2AiyKJ5P/Ba0V1+hfzAARVhJRnAAAABNTQAqAAAACAADAQ4AAgAAAAcAAAAyARIAAwAAAAEABgAAiCUABAAAAAEAAAA6AAAAAFNFQ1JFVAAAAAIAAQACAAAAAk4AAAAAAgAFAAAAAwAAAFgAAAAAAAAAOwAAAAEAAAATAAAAAQAAAC0AAAABWE1QIFsAAAA8eDp4bXBtZXRhIHhtbG5zOng9ImFkb2JlOm5zOm1ldGEvIj48ZXhpZjpHUFNMYXRpdHVkZT5TRUNSRVQ8L2V4aWY6R1BTTGF0aXR1ZGU+PC94OnhtcG1ldGE+AA==",
  avif: "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAF+bWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAADppbG9jAAAAAEQAAAMAAQAAAAEAAAJvAAAAKAACAAAAAQAAAaYAAABuAAMAAAABAAACFAAAAFsAAABtaWluZgAAAAAAAwAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAGWluZmUCAAAAAAIAAEV4aWZFeGlmAAAAACxpbmZlAgAAAAADAABtaW1lWE1QAGFwcGxpY2F0aW9uL3JkZit4bWwAAAAAKGlyZWYAAAAAAAAADmNkc2MAAgABAAEAAAAOY2RzYwADAAEAAQAAAHRpcHJwAAAAVGlwY28AAAAUaXNwZQAAAAAAAAAIAAAACAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAQANAAaAAAAACWlyb3QDAAAAGGlwbWEAAAAAAAAAAQABBQECgwSFAAAA+W1kYXQAAAAGRXhpZgAATU0AKgAAAAgAAgEOAAIAAAAHAAAAJoglAAQAAAABAAAALgAAAABTRUNSRVQAAAACAAEAAgAAAAJOAAAAAAIABQAAAAMAAABMAAAAAAAAADsAAAABAAAAEwAAAAEAAAAtAAAAATx4OnhtcG1ldGEgeG1sbnM6eD0iYWRvYmU6bnM6bWV0YS8iPjxleGlmOkdQU0xhdGl0dWRlPlNFQ1JFVDwvZXhpZjpHUFNMYXRpdHVkZT48L3g6eG1wbWV0YT4SAAoIGAi/aICGg0IyGh2Hh4Wd3HHHAsAAAJA2DPPrfL7fOcU06j+6",
};
const photo = (kind: keyof typeof PHOTOS) => Buffer.from(PHOTOS[kind], "base64");
/** What may be nowhere in the bytes of a photo without its place. A GPS part of Exif is the tag 0x8825. */
const PLACES = ["SECRET", "xmpmeta", "GPS", "\x88\x25\0\x04"];
const left = (bytes: Buffer) => PLACES.filter((text) => bytes.includes(text, 0, "latin1"));
const TURNED = Buffer.from("4d4d002a00000008000101120003000000010006000000000000", "hex");
const u16 = (value: number) => { const bytes = Buffer.alloc(2); bytes.writeUInt16BE(value); return bytes; }, u32 = (value: number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };
const text = (words: string) => Buffer.from(words, "latin1"), segment = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), text(type), body]); };

/** As a phone writes it: the picture and Exif in `mdat`, XMP in `idat`, words in a property, and a short film behind it. */
function heic({ exif = text("SECRET GPS \x88\x25\0\x04 and more of it"), elsewhere = 0, pictureAt = 0 } = {}) {
  const xmp = text("<x:xmpmeta>SECRET</x:xmpmeta>"), picture = text("the picture"), full = (version = 0) => u32(version << 24);
  const item = (id: number, type: string, words = "\0") => box("infe", full(2), u16(id), u16(0), text(type), text(words));
  const build = (base: number) => {
    const place = (id: number, way: number, at: number, length: number) => Buffer.concat([u16(id), u16(way), u16(elsewhere), u16(1), u32(at), u32(length)]);
    return Buffer.concat([box("ftyp", text("heic\0\0\0\0mif1heic")), box("meta", full(), box("hdlr", full(), text("\0\0\0\0pict\0\0\0\0\0\0\0\0\0\0\0\0\0")), box("pitm", full(), u16(1)),
      box("iinf", full(), u16(3), item(1, "hvc1"), item(2, "Exif"), item(3, "mime", "\0application/rdf+xml\0")),
      box("iloc", full(1), Buffer.from([0x44, 0]), u16(3), place(1, 0, base + pictureAt, picture.length), place(2, 0, base + picture.length, exif.length + 4), place(3, 1, 0, xmp.length)),
      box("iprp", box("ipco", box("irot", Buffer.from([1])), box("udes", text("SECRET")))), box("idat", xmp), box("uuid", text("SECRET"))),
      box("mdat", picture, u32(0), exif), box("mpvd", box("ftyp", text("mp42")), text("\xa9xyz SECRET"))]);
  };
  const base = build(0).indexOf("the picture");
  return build(base);
}

describe("a photo without its place", () => {
  it("has none in its bytes any more, still knows how it is turned, and has the same picture", () => {
    for (const kind of ["jpeg", "png", "webp", "avif"] as const) {
      const before = photo(kind), after = withoutPlace(Buffer.from(before))!;
      expect(left(before).length, kind).toBeGreaterThan(1);
      expect([kind, left(after), placeIn(after)]).toEqual([kind, [], "removable"]);
      // AVIF has that as a property of its own.
      expect(after.includes(kind === "avif" ? "irot" : TURNED), kind).toBe(true);
      // Again, there is nothing to do.
      expect(withoutPlace(Buffer.from(after))!.equals(after), kind).toBe(true);
    }
    const scan = (b: Buffer) => b.subarray(b.indexOf(Buffer.from([0xff, 0xda]))), chunk = (b: Buffer, type: string) => { const at = b.indexOf(type); return b.subarray(at, at + 4 + (type === "IDAT" ? b.readUInt32BE(at - 4) : b.readUInt32LE(at + 4))); };
    const same = (kind: keyof typeof PHOTOS, part: (b: Buffer) => Buffer) => expect(part(withoutPlace(photo(kind))!).equals(part(photo(kind))), kind).toBe(true);
    same("jpeg", scan); same("png", (b) => chunk(b, "IDAT")); same("webp", (b) => chunk(b, "VP8 "));
    // In place, so nothing moves.
    expect(withoutPlace(photo("avif"))!.length).toBe(photo("avif").length);
  });

  it("loses what is behind the picture in a JPEG, notes of programs and comments, and keeps its colors", () => {
    const plain = photo("jpeg"), icc = segment(0xe2, text("ICC_PROFILE\0\x01\x01colors")), adobe = segment(0xee, text("Adobe\0d\0\0\0\0\x01"));
    const more = [icc, adobe, segment(0xe2, text("MPF\0SECRET")), segment(0xed, text("Photoshop 3.0\x008BIM SECRET")), segment(0xeb, text("JP SECRET")), segment(0xfe, text("SECRET"))];
    const after = withoutPlace(Buffer.concat([plain.subarray(0, 2), ...more, plain.subarray(2), plain, text("\0\0\0\x18ftypmp42 \xa9xyz SECRET")]))!;
    expect([left(after), after.includes(icc), after.includes(adobe), after.includes("MPF"), after.indexOf(Buffer.from([0xff, 0xd9]))]).toEqual([[], true, true, false, after.length - 2]);
    // Cut off in the middle of the picture: what there is stays, and has an end.
    expect(withoutPlace(plain.subarray(0, -10))!.subarray(-2).toString("hex")).toBe("ffd9");
  });

  it("is written over where it is in a HEIC, and nothing else is", () => {
    const before = heic(), after = withoutPlace(Buffer.from(before))!;
    expect([left(before).length, left(after), after.length]).toEqual([4, [], before.length]);
    for (const stays of ["the picture", "hvc1", "irot", "Exif", "application/rdf+xml"]) expect(after.indexOf(stays), stays).toBe(before.indexOf(stays));
    // An Exif with nothing in it.
    expect(after.subarray(after.indexOf("the picture") + 11, after.indexOf("the picture") + 33).toString("latin1")).toBe("\0\0\0\0MM\0*\0\0\0\x08\0\0\0\0\0\0\0\0\0\0");
    expect(after.includes("mpvd")).toBe(false);
  });

  it("is not there when the file is not built as it says, rather than one with a place in it", () => {
    // Another file, a place that is the one of the picture too, and one that no table knows of.
    expect(withoutPlace(heic({ elsewhere: 1 }))).toBeUndefined();
    expect(withoutPlace(heic({ pictureAt: 9 }))).toBeUndefined();
    expect(withoutPlace(Buffer.concat([heic(), box("mdat", text("Exif\0\0MM"))]))).toBeUndefined();
    expect(withoutPlace(Buffer.concat([heic(), text("SECRET behind it")]))).toBeUndefined();
    expect(withoutPlace(text("no photo"))).toBeUndefined();
    for (const bytes of [photo("jpeg"), photo("png"), photo("webp"), photo("avif"), heic()]) {
      for (let end = 0; end < bytes.length; end++) { const after = withoutPlace(Buffer.from(bytes.subarray(0, end))); if (after) expect([end, left(after)]).toEqual([end, []]); }
      // Whatever else is damaged, it comes to an end and throws nothing.
      for (let at = 0; at < bytes.length; at++) for (const value of [0, 1, 0x7f, 0xff]) { const broken = Buffer.from(bytes); broken[at] = value; withoutPlace(broken); }
    }
  });

  it("is only for files that can have one, and films and raw photos can. A sound in an MP4 is in soundPlace.test.ts", () => {
    const kinds = Object.entries({ mp4: "\0\0\0\x18ftypmp42", mov: "\0\0\0\x14ftypqt  ", old: "\0\0\0\x08wide", m4a: "\0\0\0\x18ftypM4A ", dng: "II*\0", nef: "MM\0*", rw2: "IIU\0", raf: "FUJIFILMCCD-RAW ", webm: "\x1aE\xdf\xa3", avi: "RIFF\0\0\0\0AVI ", jxl: "\0\0\0\x0cJXL \r\n", pdf: "%PDF-1.7", gif: "GIF89a", words: "Milk and eggs", zip: "PK\x03\x04", none: "" });
    expect(Object.fromEntries(kinds.map(([kind, start]) => [kind, placeIn(text(start))]))).toEqual({ mp4: "stuck", mov: "stuck", old: "stuck", m4a: "removable", dng: "stuck", nef: "stuck", rw2: "stuck", raf: "stuck", webm: "stuck", avi: "stuck", jxl: "stuck", pdf: "none", gif: "none", words: "none", zip: "none", none: "none" });
  });
});
