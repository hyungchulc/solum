// The one place that names the site's public address.
// The domain is not decided yet, so this is a placeholder. When the domain is
// bought, replace it here (no trailing slash) and rebuild. Canonical URLs,
// hreflang links, Open Graph URLs, the sitemap, robots.txt and llms.txt all
// read this value. SITE_URL in the environment overrides it for preview builds.
export const SITE_URL = (process.env.SITE_URL || "https://example.com").replace(/\/+$/, "");

export const SITE_NAME = "Solum";

// Where companies can reach the owner besides the contact form.
export const OWNER_GITHUB = "https://github.com/hyungchulc";
