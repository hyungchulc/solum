import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('root LICENSE and website public/license.txt match and cover tightened proprietary terms', () => {
  const license = read('LICENSE');
  const websiteLicense = read('apps/website/public/license.txt');
  assert.equal(websiteLicense, license);

  assert.match(license, /Solum is proprietary software\. It is not open source\./);
  assert.match(license, /build the Source themselves.*free of charge.*personal,\s+non-commercial purposes/is);
  assert.match(license, /Official Builds.*not granted free of charge by this\s+Source license/is);
  assert.match(license, /separate prior written license agreement.*regardless of whether Solum is built from Source or\s+installed from an Official Build/is);
  assert.match(license, /@hyungchulc/);
  assert.match(license, /sell, resell, monetize/i);
  assert.match(license, /unchanged copies, rebranded copies, repackaged\s+installers or archives, modified copies or builds, or paid or free\s+bundles/is);
  assert.match(license, /If and when the Source is made publicly viewable\s+on GitHub/is);
  assert.match(license, /GitHub Terms of Service/i);
  assert.match(license, /Third-party components/i);
  assert.doesNotMatch(license, /\$\d/);
});

test('README, CONTRIBUTING, and website align without promising free official builds or claiming public visibility', () => {
  const readme = read('README.md');
  assert.match(readme, /Personal self-build \(free\)/);
  assert.match(readme, /Official builds and updates/);
  assert.match(readme, /No unauthorized resale or redistribution/);
  assert.match(readme, /@hyungchulc/);
  assert.doesNotMatch(readme, /from the public source/i);

  const contributing = read('CONTRIBUTING.md');
  assert.match(contributing, /The Solum repository is private/);

  const landing = read('apps/website/src/components/Landing.astro');
  assert.doesNotMatch(landing, /"price":\s*"0"/);
  assert.doesNotMatch(landing, /price:\s*"0"/);

  for (const path of ['apps/website/src/i18n/en.ts', 'apps/website/src/i18n/ko.ts', 'apps/website/src/pages/llms.txt.ts']) {
    const text = read(path);
    assert.doesNotMatch(text, /public source|공개 소스/i, `${path} must not claim the private repo is already public`);
  }
});

test('private-compatible CI preserves self-hosted runners, required check, concurrency, and checkout hardening', () => {
  const ci = read('.github/workflows/ci.yml');
  const mq = read('.github/workflows/merge-queue.yml');
  const allowedPrivateRunners = new Set(['[self-hosted, solum-linux]', '[self-hosted, solum-mac]']);

  for (const [name, src] of [['ci.yml', ci], ['merge-queue.yml', mq]]) {
    assert.doesNotMatch(src, /pull_request_target/, `${name} must not use pull_request_target`);
    const runsOn = Array.from(src.matchAll(/^\s+runs-on:\s*(.+)$/gm), (m) => m[1].trim());
    assert.ok(runsOn.length > 0, `${name} must declare runs-on`);
    for (const label of runsOn) {
      assert.ok(allowedPrivateRunners.has(label), `${name} must stay private-compatible (no paid hosted runners): ${label}`);
    }
    const checkouts = src.match(/uses:\s*actions\/checkout@v4/g) || [];
    const persistFalse = src.match(/persist-credentials:\s*false/g) || [];
    assert.equal(persistFalse.length, checkouts.length, `${name} must set persist-credentials: false on every checkout`);
  }

  assert.match(ci, /^permissions:\n  contents: read$/m);
  assert.match(ci, /group: ci-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}/);
  assert.match(ci, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(ci, /name: CI required/);
  assert.match(mq, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
});
