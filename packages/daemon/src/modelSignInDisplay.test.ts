import { expect, it } from "vitest";
import type { ModelProviderInfo } from "@solum/core";
import { displayModelSignIns, noteModelSignIn } from "./modelSignInDisplay.js";

it("separates an installed but signed-out program from the models and accounts it could answer with", () => {
  const codex: ModelProviderInfo = { id: "codex", name: "Codex", kind: "cli", available: true, note: "" };
  const models: ModelProviderInfo[] = [
    codex,
    { ...codex, id: "codex/fixture", provider: "codex" },
    { ...codex, id: "codex@12345678", account: { program: "codex", account: "12345678" } },
    { id: "apple-intelligence", kind: "local", available: true, name: "Apple Intelligence", note: "" },
  ];
  const primary = (id: string) => id, added = () => "codex@12345678", scope = {};
  expect(displayModelSignIns(scope, models, primary)).toEqual(models);
  noteModelSignIn(scope, [{ id: "codex", signedIn: false }]);
  noteModelSignIn(scope, [{ id: "codex", signedIn: null }]);
  expect(displayModelSignIns(scope, models, primary).map(row => row.available)).toEqual([false, false, true, true]);
  expect(displayModelSignIns(scope, models, primary)[0]).toMatchObject({ installed: true, signedIn: false });
  expect(displayModelSignIns(scope, models, added)).toEqual(models);
  expect(displayModelSignIns({}, models, primary)).toEqual(models);
  noteModelSignIn(scope, [{ id: "codex", signedIn: true }]);
  expect(displayModelSignIns(scope, models, primary).map(row => row.available)).toEqual([true, true, true, true]);
});
