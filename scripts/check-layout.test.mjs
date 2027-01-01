import assert from "node:assert/strict";
import { test } from "node:test";
import { applyAllowlist, LAYOUT_ALLOWLIST } from "./testing/layout-allowlist.mjs";
import { scanLayout } from "./testing/layout-scan.mjs";

test("every layout allowlist entry names a rule, a pattern and a reason", () => {
  assert.ok(Array.isArray(LAYOUT_ALLOWLIST) && LAYOUT_ALLOWLIST.length > 0 && LAYOUT_ALLOWLIST.length <= 6);
  for (const entry of LAYOUT_ALLOWLIST) {
    assert.ok(["control-gap", "row-centre", "row-space", "text-cut", "paragraph-size", "answer-details-edge", "role-name", "setup-keys-indent", "heading-focus", "heading-focus-box"].includes(entry.rule), entry.rule);
    assert.ok(entry.match instanceof RegExp && entry.match.source.length > 2, String(entry.match));
    assert.ok(typeof entry.reason === "string" && entry.reason.length > 15, entry.reason);
  }
});

test("the allowlist keeps a Task review paragraph finding and lets a joined segmented control pass", () => {
  const findings = [
    { rule: "paragraph-size", el: ".task-reconciliation-list p", text: "No unresolved Task starts to review.", message: "bare paragraph is 13.5 px beside 12.5 px controls" },
    { rule: "control-gap", el: "div.settings-row > div.settings-control > div.segments > button", text: "Dark", message: "two controls 2 px apart in one row of .segments" },
  ];
  const { kept, allowed } = applyAllowlist(findings);
  assert.deepEqual(kept.map(finding => finding.rule), ["paragraph-size"]);
  assert.deepEqual(allowed.map(finding => finding.rule), ["control-gap"]);
  assert.ok(allowed[0].reason.length > 15);
});

test("the in-page scanner serializes as a function the browser can run", () => {
  const source = scanLayout.toString();
  assert.match(source, /^function scanLayout\(\)/);
  for (const rule of ["control-gap", "row-centre", "row-space", "text-cut", "paragraph-size"]) assert.ok(source.includes(`'${rule}'`), rule);
});
