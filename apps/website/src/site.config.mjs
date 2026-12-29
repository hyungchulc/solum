// The one place that names the site's public address: https://solum.sh.
// Change it here (no trailing slash) and rebuild if the domain ever changes. Canonical URLs,
// hreflang links, Open Graph URLs, the sitemap, robots.txt and llms.txt all
// read this value. SITE_URL in the environment overrides it for preview builds.
export const SITE_URL = (process.env.SITE_URL || "https://solum.sh").replace(/\/+$/, "");

export const SITE_NAME = "Solum";

// Where companies can reach the owner besides the contact form.
export const OWNER_GITHUB = "https://github.com/hyungchulc";
