import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { en } from "../src/i18n/en";
import { ko } from "../src/i18n/ko";

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path: string) => readFileSync(at(path), "utf8");
const forms = readdirSync(at("src/components")).filter((file) => file.endsWith(".astro"))
  .flatMap((file) => [...read(`src/components/${file}`).matchAll(/<form\b[\s\S]*?>\s*\n/g)].map(([tag]) => ({ file, tag })));

/** What `public/site.js` says in every case. The waitlist has two more of its own. */
const MESSAGES = ["sending", "invalid", "verify", "limited", "error"];

describe("the forms of the site", () => {
  it("are the waitlist and the one for companies", () => {
    expect(forms.map(({ file }) => file).sort()).toEqual(["Landing.astro", "WaitlistForm.astro"]);
  });

  it.each(forms)("in $file goes to a function that is there, and site.js handles it", ({ tag }) => {
    const [, name] = /\baction="\/api\/([a-z]+)"/.exec(tag) ?? [];
    expect(name && existsSync(at(`functions/api/${name}.ts`))).toBe(true);
    // Turnstile's token is for this name, and the function checks it.
    expect(tag).toContain(`data-form="${name}"`);
    expect(read(`functions/api/${name}.ts`)).toMatch(new RegExp(`verifyTurnstile\\([^)]*, "${name}"\\)`));
    expect(tag).toContain("data-sitekey={siteKey}");
    for (const message of [...MESSAGES, ...(name === "waitlist" ? ["joined", "already"] : ["sent"])]) expect(tag).toContain(`data-msg-${message}={`);
  });

  it.each([["en", en], ["ko", ko]])("offers companies only team sizes that the function takes (%s)", (_, t) => {
    const [, taken] = /TEAM_SIZES = new Set\((\[.*?\])\)/.exec(read("functions/api/contact.ts"))!;
    expect(t.companies.form.sizes.map(([value]) => value).filter(Boolean)).toEqual(JSON.parse(taken!));
  });
});
