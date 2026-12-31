const { readdirSync, readFileSync } = require("node:fs");
const path = require("node:path");

/** All that this app itself has written. */
function sources(folder = path.join(__dirname, "src")) {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name)).sort().map((name) => readFileSync(path.join(folder, name), "utf8")).join("\n");
}

/** Leaves out of a catalog what this app never shows. A catalog has one text on each line, as `scripts/translations.mjs` writes it. */
function fewer(catalog, used) {
  return catalog.split("\n").filter((line) => {
    const key = /^\s*("(?:[^"\\]|\\.)*"):\s*"(?:[^"\\]|\\.)*",?\s*$/.exec(line)?.[1];
    return !key || used.includes(key);
  }).join("\n");
}

let used;
module.exports = {
  sources, fewer,
  getCacheKey: (options) => require("@expo/metro-config/babel-transformer").getCacheKey(options),
  transform(props) {
    const usual = require("@expo/metro-config/babel-transformer");
    if (!/[\\/]i18n[\\/]locales[\\/][\w-]+\.ts$/.test(props.filename)) return usual.transform(props);
    used ??= sources();
    return usual.transform({ ...props, src: fewer(props.src, used) });
  },
};
