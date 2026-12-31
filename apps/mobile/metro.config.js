const { createHash } = require("node:crypto");
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const app = __dirname, repository = path.resolve(app, "../..");
const config = getDefaultConfig(app);

// What is shared comes from its one place in the repository and is not copied. Its packages are those of this app.
config.watchFolders = [path.join(repository, "packages/core/src"), path.join(repository, "apps/desktop/src/i18n")];
config.resolver.resolveRequest = (context, name, platform) => {
  const outside = !context.originModulePath.startsWith(app + path.sep), relative = /^\.{1,2}\//.test(name);
  const from = outside && !relative ? { ...context, originModulePath: path.join(app, "index.ts") } : context;
  // `./texts.js` of a TypeScript file is `./texts.ts`.
  return from.resolveRequest(from, outside && relative ? name.replace(/\.js$/, "") : name, platform);
};

// The catalogs have thousands of texts of the desktop app. Only those whose key stands in this app go into it, so a new text needs a new start of Metro.
const { sources } = require("./metro.texts.js");
config.transformer.babelTransformerPath = path.join(app, "metro.texts.js");
config.cacheVersion = createHash("sha256").update(sources()).digest("hex");

module.exports = config;
