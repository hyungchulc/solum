import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findButtonSwaps } from "./testing/button-swap.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DESKTOP = join(ROOT, "apps/desktop/src");

function tsxFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith(".tsx") ? [path] : [];
  });
}

test("finds the footer of the Setup bug: Next and Finish setup without keys, and not once they have theirs", () => {
  const old = `
    <footer>
      {step<steps.length-1?<button type="button" onClick={()=>setStep(step+1)}>Next</button>
        :<button type="submit" form={formId}>Finish setup</button>}
    </footer>`;
  const found = findButtonSwaps(old, "OnboardingModal.tsx");
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].types, ["button", "submit"]);
  assert.equal(found[0].line, 3);

  const fixed = `
    <footer>
      {step<steps.length-1?<button key="next" type="button" onClick={()=>setStep(step+1)}>Next</button>
        :<button key="finish" type="submit" form={formId}>Finish setup</button>}
    </footer>`;
  assert.deepEqual(findButtonSwaps(fixed, "OnboardingModal.tsx"), []);
});

test("reads the implicit submit of a button without a type, and leaves alone two buttons of the same type or neither a button", () => {
  // A button without `type` submits, as `type="submit"` does: no difference to guard against.
  assert.deepEqual(findButtonSwaps(`{on ? <button>Save</button> : <button type="submit">Save</button>}`), []);
  // Both are plain buttons, so sharing one place is harmless even without keys.
  assert.deepEqual(findButtonSwaps(`{on ? <button type="button">One</button> : <button type="button">Two</button>}`), []);
  // One plain button and one that submits: each needs its own key.
  assert.equal(findButtonSwaps(`{on ? <button type="button">One</button> : <button>Two</button>}`).length, 1);
  // One key alone is not enough: React must see two different elements.
  assert.equal(findButtonSwaps(`{on ? <button key="a" type="button">One</button> : <button>Two</button>}`).length, 1);
  // A link or another element beside a button is not this fault.
  assert.deepEqual(findButtonSwaps(`{on ? <a href="#">One</a> : <button type="submit">Two</button>}`), []);
});

test("keeps two buttons with a different type from sharing one place without a key in apps/desktop/src", () => {
  const found = tsxFiles(DESKTOP).flatMap((file) => findButtonSwaps(readFileSync(file, "utf8"), file));
  assert.deepEqual(found.map(({ file, line, types, text }) => `${file}:${line} ${types.join("/")} ${text}`), []);
});
