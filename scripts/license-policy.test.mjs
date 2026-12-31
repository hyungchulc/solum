import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");

const PACKAGE_MANIFESTS = [
  "package.json",
  "packages/core/package.json",
  "packages/daemon/package.json",
  "apps/desktop/package.json",
  "apps/website/package.json",
];
const CARGO_MANIFESTS = ["apps/desktop/src-tauri/Cargo.toml", "native/managed-launch/Cargo.toml"];

test("root LICENSE and website public/license.txt match and state the tightened proprietary terms", () => {
  const license = read("LICENSE");
  assert.equal(read("apps/website/public/license.txt"), license);

  assert.match(license, /Solum is proprietary software\. It is not open source\./);
  assert.match(license, /build the Source themselves.*free of charge.*personal,\s+non-commercial purposes/is);
  assert.match(license, /Official Builds.*not granted free of charge by this\s+Source license/is);
  assert.match(license, /separate prior written license agreement.*regardless of whether Solum is built from Source or\s+installed from an Official Build/is);
  assert.match(license, /@hyungchulc/);
  assert.match(license, /hyungchulc@gmail\.com/);
  assert.match(license, /sell, resell, monetize/i);
  assert.match(license, /unchanged copies, rebranded copies, repackaged\s+installers or archives, modified copies or builds, or paid or free\s+bundles/is);
  assert.match(license, /The Source is publicly viewable on GitHub; making\s+it public grants other GitHub users only the platform rights/is);
  assert.doesNotMatch(license, /If and when the Source is made publicly viewable/i);
  assert.match(license, /GitHub Terms of Service/i);
  assert.match(license, /Third-party components/i);
  assert.doesNotMatch(license, /\$\d/);
});

test("Section 4 prohibitions stay subject to GitHub terms, third-party rights (Section 7), and applicable law", () => {
  const license = read("LICENSE");
  assert.match(license, /subject to Sections 5 and 7 and applicable law/);
  assert.doesNotMatch(license, /subject only to Section 5/);
  assert.match(license, /such as MIT and SIL Open Font License notices/is);
  assert.match(license, /does not modify or restrict rights granted under\s+those third-party licenses or by applicable law/is);
});

test("every package manifest references the root LICENSE that exists", () => {
  for (const manifest of PACKAGE_MANIFESTS) {
    const path = join(root, manifest);
    const json = JSON.parse(readFileSync(path, "utf8"));
    const match = /^SEE LICENSE IN (.+)$/.exec(json.license ?? "");
    assert.ok(match, `${manifest} must use "SEE LICENSE IN <file>"`);
    const target = resolve(dirname(path), match[1]);
    assert.ok(existsSync(target), `${manifest} references ${match[1]}, which does not exist`);
    assert.equal(target, join(root, "LICENSE"), `${manifest} must reference the root LICENSE`);
    assert.equal(json.private, true, `${manifest} must stay private`);
  }
});

test("Cargo manifests use the root LICENSE and are not publishable", () => {
  for (const manifest of CARGO_MANIFESTS) {
    const text = read(manifest);
    const match = /^license-file\s*=\s*"([^"]+)"/m.exec(text);
    assert.ok(match, `${manifest} must set license-file`);
    const target = resolve(dirname(join(root, manifest)), match[1]);
    assert.ok(existsSync(target), `${manifest} license-file ${match[1]} does not exist`);
    assert.equal(target, join(root, "LICENSE"), `${manifest} license-file must resolve to the root LICENSE`);
    assert.match(text, /^publish\s*=\s*false$/m);
  }
});

test("README, CONTRIBUTING, and website copy align on the public source-available repository without promising free official builds or claiming open source", () => {
  const readme = read("README.md");
  assert.match(readme, /Personal self-build \(free\)/);
  assert.match(readme, /Official builds and updates/);
  assert.match(readme, /No unauthorized resale or redistribution/);
  assert.match(readme, /@hyungchulc/);
  assert.match(readme, /The repository is public on GitHub/);
  assert.doesNotMatch(readme, /If and when the repository is made public/i);
  assert.doesNotMatch(readme, /from the public source/i);

  const contributing = read("CONTRIBUTING.md");
  assert.match(contributing, /The Solum repository is a public, source-available repository \(not open source\)/);
  assert.doesNotMatch(contributing, /repository is private/i);
  assert.match(contributing, /proprietary software/);

  const schema = read("apps/website/src/schema.ts");
  assert.doesNotMatch(schema, /price:\s*"0"/);
  assert.match(schema, /license: `\$\{SITE_URL\}\/license\.txt`/);

  for (const path of ["apps/website/src/i18n/en.ts", "apps/website/src/i18n/ko.ts", "apps/website/src/llms.ts"]) {
    const text = read(path);
    assert.doesNotMatch(text, /public source|공개 소스/i, `${path} must not label Solum as open source (public source-available, not open source)`);
  }
  const en = read("apps/website/src/i18n/en.ts");
  assert.match(en, /The source is public on GitHub/);
  assert.doesNotMatch(en, /If and when source is made public/i);
  const ko = read("apps/website/src/i18n/ko.ts");
  assert.match(ko, /소스는 GitHub에 공개되어 있어요/);
  assert.doesNotMatch(ko, /소스가 GitHub에 공개되는 경우/);
  for (const path of ["apps/website/src/i18n/en.ts", "apps/website/src/i18n/ko.ts"]) {
    const text = read(path);
    assert.doesNotMatch(text, /Solum is free for (personal|individuals)/i, `${path} must not promise free personal use of official builds`);
    assert.doesNotMatch(text, /개인의 비상업적 사용[은에] 무료/, `${path} must not promise free personal use of official builds`);
  }
});

test("third-party license notices stay present and the license preserves their rights", () => {
  for (const path of [
    "apps/website/public/fonts/OFL-Inter.txt",
    "apps/website/public/fonts/OFL-Pretendard.txt",
    "apps/desktop/src/assets/fonts/OFL-Inter.txt",
    "apps/desktop/src/assets/fonts/OFL-Pretendard.txt",
    "apps/desktop/public/licenses/EvilCharts.LICENSE",
    "apps/desktop/src/components/charts/EvilCharts.LICENSE",
    "docs/third-party/reprise-MIT.txt",
    "docs/third-party/unicode-3.0.txt",
    "docs/third-party/whisper.cpp-MIT.txt",
    "docs/third-party/whisper-models-MIT.txt",
  ]) {
    assert.ok(existsSync(join(root, path)), `${path} is missing`);
  }
  assert.match(read("apps/website/public/fonts/OFL-Inter.txt"), /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(read("docs/third-party/reprise-MIT.txt"), /MIT License/);
  assert.match(read("docs/third-party/unicode-3.0.txt"), /UNICODE LICENSE V3/);
  assert.match(read("docs/third-party/whisper.cpp-MIT.txt"), /MIT License\s+Copyright \(c\) 2023-2026 The ggml authors/);
  assert.match(read("docs/third-party/whisper-models-MIT.txt"), /MIT License\s+Copyright \(c\) 2022 OpenAI/);
  assert.match(read("LICENSE"), /third-party software, libraries,\s+upstream components, and fonts that remain under their own respective\s+licenses/is);
});
