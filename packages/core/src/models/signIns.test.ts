import { afterEach, expect, it, vi } from "vitest";
import type { ModelProviderInfo } from "../types.js";
import { noteSignIn, signInOf, withSignIns } from "./signIns.js";

afterEach(() => { vi.restoreAllMocks(); });

it("separates an installed but signed-out program from the models and accounts it could answer with", () => {
  const codex: ModelProviderInfo = { id: "codex", name: "Codex", kind: "cli", available: true, note: "" };
  const models: ModelProviderInfo[] = [
    codex,
    { ...codex, id: "codex/fixture", provider: "codex" },
    { ...codex, id: "codex@12345678", account: { program: "codex", account: "12345678" } },
    { id: "apple-intelligence", kind: "local", available: true, name: "Apple Intelligence", note: "" },
  ];
  const primary = { chosenLogin: (id: string) => id }, added = { chosenLogin: () => "codex@12345678" }, scope = {};
  expect(withSignIns(scope, models, primary)).toEqual(models);
  noteSignIn(scope, [{ id: "codex", signedIn: false }]);
  noteSignIn(scope, [{ id: "codex", signedIn: null }]);
  expect(withSignIns(scope, models, primary).map(row => row.available)).toEqual([false, false, true, true]);
  expect(withSignIns(scope, models, primary)[0]).toMatchObject({ installed: true, signedIn: false });
  expect(withSignIns(scope, models, added)).toEqual(models);
  expect(withSignIns({}, models, primary)).toEqual(models);
  // A request looks again after a while, and what somebody sees stays until the program says something else.
  const now = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(now + 5 * 60_000);
  expect([withSignIns(scope, models, { ...primary, toAsk: true })[0], withSignIns(scope, models, primary)[0]!.available, signInOf(scope, "codex/fixture")]).toEqual([codex, false, false]);
  noteSignIn(scope, [{ id: "codex", signedIn: true }]);
  expect(withSignIns(scope, models, primary).map(row => row.available)).toEqual([true, true, true, true]);
  expect([signInOf(scope, "codex"), signInOf(scope, "codex@12345678")]).toEqual([true, undefined]);
});
