import { defineConfig } from "astro/config";
import { SITE_URL } from "./src/site.config.mjs";

// Static output: plain HTML, CSS and a little JS, served by Cloudflare Pages.
// The waitlist and contact endpoints live in ./functions and run as Pages Functions.
export default defineConfig({
  site: SITE_URL,
  output: "static",
  trailingSlash: "always",
  build: { format: "directory", inlineStylesheets: "never" },
  i18n: {
    defaultLocale: "en",
    locales: ["en", "ko"],
    routing: { prefixDefaultLocale: false },
  },
  devToolbar: { enabled: false },
});
