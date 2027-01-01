// Makes every icon of the app and the website from the drawings in apps/desktop/src-tauri/icons/source.
// It needs `rsvg-convert` of librsvg (brew install librsvg, apt install librsvg2-bin). Run it after a drawing was changed:
//   node scripts/icons.mjs
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const icons = join(import.meta.dirname, "../apps/desktop/src-tauri/icons");
const source = (name) => readFileSync(join(icons, "source", `${name}.svg`), "utf8");
const render = (svg, size) => execFileSync("rsvg-convert", ["-w", `${size}`, "-h", `${size}`], { input: svg, maxBuffer: 1 << 26 });
const draw = (name, size) => render(source(name), size);
const save = (file, bytes) => writeFileSync(join(icons, file), bytes);

/** Up to 48 pixels it is the drawing with less in it. A Mac wants a margin around a larger one, and Windows wants none. */
const SMALL = 48;
const app = (size) => draw(size <= SMALL ? "app-small" : "app", size);
const windows = (size) => size <= SMALL ? app(size) : render(source("app").replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"'), size);

for (const [file, size] of [["32x32.png", 32], ["128x128.png", 128], ["128x128@2x.png", 256], ["icon.png", 512]]) save(file, app(size));

const block = (type, data) => { const head = Buffer.alloc(8); head.write(type, 0, "latin1"); head.writeUInt32BE(data.length + 8, 4); return Buffer.concat([head, data]); };
// 16@2x, 32@2x, 128, 128@2x, 256, 256@2x, 512, 512@2x
const sizes = [["ic11", 32], ["ic12", 64], ["ic07", 128], ["ic13", 256], ["ic08", 256], ["ic14", 512], ["ic09", 512], ["ic10", 1024]];
save("icon.icns", block("icns", Buffer.concat(sizes.map(([type, size]) => block(type, draw("app", size))))));

const pictures = [16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: windows(size) }));
const list = Buffer.alloc(6 + 16 * pictures.length);
list.writeUInt16LE(1, 2); list.writeUInt16LE(pictures.length, 4);
let at = list.length;
pictures.forEach(({ size, png }, i) => {
  const entry = 6 + 16 * i;
  list[entry] = list[entry + 1] = size % 256;
  list.writeUInt16LE(1, entry + 4); list.writeUInt16LE(32, entry + 6);
  list.writeUInt32LE(png.length, entry + 8); list.writeUInt32LE(at, entry + 12);
  at += png.length;
});
save("icon.ico", Buffer.concat([list, ...pictures.map(({ png }) => png)]));

for (const state of ["", "-recording", "-agents", "-paused"]) {
  // The menu bar of a Mac colors these itself, so only what is not see-through counts. The eyes are holes.
  save(`tray-template${state}@2x.png`, draw(`tray-template${state}`, 44));
  save(`tray-color${state}.png`, draw(`tray-color${state}`, 32));
}
// Only a Mac looks at the screen.
save("tray-template-permission@2x.png", draw("tray-template-permission", 44));
save("tray-template-capture@2x.png", draw("tray-template-capture", 44));
for (const place of ["desktop", "website"]) copyFileSync(join(icons, "source/app-small.svg"), join(import.meta.dirname, "../apps", place, "public/favicon.svg"));

// The phone. iOS cuts the corners itself and wants no see-through part, and Android cuts a shape of its own out of the middle two thirds.
const phone = (name, svg) => writeFileSync(join(import.meta.dirname, "../apps/mobile/assets", name), render(svg, 1024));
phone("icon.png", source("app").replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"').replace(' clip-path="url(#tile)"', ""));
phone("icon-front.png", source("app").replace('viewBox="0 0 1024 1024"', 'viewBox="-212 -212 1448 1448"'));
