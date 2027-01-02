import { expect, it } from "vitest";
import { isUsedUp, limitText } from "../models/limits.js";
import type { SolumText } from "../texts.js";
import { homeProblem } from "./homeProblem.js";

const claude = (reason: string | SolumText): SolumText => ({ key: "{name}: {reason}", params: { name: "Claude", reason } });

it("says that a limit is used up and until when, and never in the words of the program", () => {
  const known = claude(limitText({ window: "seven_day", resetsAt: "2030-01-10T12:00:00.000Z" }));
  expect(homeProblem(known)).toEqual(known);
  expect(homeProblem(claude("You've hit your weekly limit. Upgrade at https://example.com/plans"))).toEqual(claude({ key: "Its limit is used up." }));
  expect(homeProblem(claude("Error: /Users/me/notes.md was not found"))).toEqual(claude({ key: "It returned no answer." }));
});

it("tells a used-up limit of the one that was asked from every other reason", () => {
  for (const hit of [{}, { window: "five_hour" }, { resetsAt: "2030-01-10T12:00:00.000Z" }, { window: "seven_day_opus", resetsAt: "2030-01-10T12:00:00.000Z" }] as const) expect(isUsedUp(claude(limitText(hit)))).toBe(true);
  expect(isUsedUp({ key: "{name} says that the credit or the spending limit of your account there is used up.", params: { name: "OpenAI" } })).toBe(true);
  expect(isUsedUp(claude({ key: "It is not signed in." }))).toBe(false);
  // Every other one was asked already.
  expect(isUsedUp({ key: "No model in your Auto list could answer. {reasons}", params: { reasons: [claude(limitText({}))] } })).toBe(false);
});
