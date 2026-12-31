import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { NODE_RELEASE } from './stage-node.mjs';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/linux-packages.yml'), mac = read('.github/workflows/macos-package-verify.yml');
const steps = [...workflow.matchAll(/^( +)run: \|\n((?:\1 .*\n|\n)+)/gm)].map(([, , text]) => text.replace(/\$\{\{.*?\}\}/g, 'x'));

test('runs only on request, reads only, and publishes nothing', () => {
  assert.equal(/^on:\n((?: .*\n|\n)+)/m.exec(workflow)[1].trim(), 'workflow_dispatch:');
  assert.equal(/^permissions:\n((?: .*\n)+)/m.exec(workflow)[1].trim(), 'contents: read');
  assert.equal(workflow.match(/permissions:/g).length, 1);
  assert.doesNotMatch(workflow, /secrets\.|github\.token|GH_TOKEN|gh release/);
  assert.match(workflow, /retention-days: [1-7]\n/);
});
test('names every action by its commit', () => {
  const used = [...workflow.matchAll(/uses: (.*)/g)].map(([, name]) => name);
  assert.equal(used.length, 7);
  for (const name of used) assert.match(name, /^[\w-]+\/[\w-]+@[a-f0-9]{40} # v\d+\.\d+\.\d+$/);
});
test('takes the bundler and the Node of the other build, and the oldest Ubuntu', () => {
  const version = /tauri-cli (\d+\.\d+\.\d+)'/.exec(mac)[1];
  assert.deepEqual([...workflow.matchAll(/(?:tauri-cli --version|--tauri-cli-version) (\S+)/g)].map(([, found]) => found), [version, version]);
  assert.ok([...workflow.matchAll(/node-version: (\S+)/g)].every(([, found]) => found === NODE_RELEASE.version));
  assert.match(/ {2}build:\n[\s\S]*?runs-on: (\S+)/.exec(workflow)[1], /^ubuntu-22\.04$/);
  for (const [, script] of workflow.matchAll(/scripts\/([\w.-]+\.mjs)/g)) assert.ok(existsSync(new URL(script, import.meta.url)), script);
});
test('every step is a script that bash can read', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  assert.equal(steps.length, 7);
  for (const step of steps) { const { status, stderr } = spawnSync('bash', ['-n'], { input: step, encoding: 'utf8' }); assert.equal(status, 0, stderr); }
});
