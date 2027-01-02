import type { ConversationTurn, HomeActive, HomeConversationState, HomeNext } from "@solum/core";
import { describe, expect, it } from "vitest";
import { elapsedText, homeWorksPrompt, JUST_ENDED_MS, MOST_LINES, RUNNING_CHARS, runningCall, TITLE_CHARS, workListText, worksOf, workTitle } from "./homeWorks.js";

const NOW = Date.parse("2026-12-31T12:45:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const active = (patch: Partial<HomeActive> = {}): HomeActive => ({
  id: "turn-1", message: "List my open tasks", onDevice: false, phase: "running", startedAt: ago(3 * 60_000), ...patch,
});
const queued = (patch: Partial<HomeNext> = {}): HomeNext => ({
  id: "next-1", message: "What is a heron?", onDevice: false, files: [], createdAt: ago(40_000), revision: 1, state: "waiting", ...patch,
});
const turn = (patch: Partial<ConversationTurn> = {}): ConversationTurn => ({
  id: 1, message: "What time is my train?", reply: "At nine.", modelUsed: "claude", onDevice: false, context: [], files: [], createdAt: ago(60_000), ...patch,
});

describe("workTitle", () => {
  it("puts a request on one line without runs of space", () => {
    expect(workTitle("  List\n\n my\topen   tasks  ")).toBe("List my open tasks");
  });

  it("keeps a title that fits and ends a longer one in an ellipsis within the limit", () => {
    const exact = "a".repeat(TITLE_CHARS);
    expect(workTitle(exact)).toBe(exact);
    const long = workTitle("word ".repeat(40));
    expect(long.length).toBeLessThanOrEqual(TITLE_CHARS);
    expect(long).toBe("word ".repeat(15) + "word…");
  });

  it("goes by a smaller limit when one is given", () => {
    expect(workTitle("abcdefghij", 5)).toBe("abcd…");
  });

  it("has nothing to show when there are no words", () => {
    expect(workTitle(" \n\t ")).toBe("");
  });

  it("never leaves half of a placeholder where the cut falls", () => {
    // The value was taken out of the whole text first; its placeholder lies on the 80th character.
    const title = workTitle("a".repeat(71) + "[EMAIL_1]" + " and more");
    expect(title).toBe("a".repeat(71) + "…");
    expect(workTitle("a".repeat(75) + "[EMAIL_1]" + " and more")).toBe("a".repeat(75) + "…");
    expect(workTitle("a".repeat(70) + "[EMAIL_1]" + " and more")).toBe("a".repeat(70) + "[EMAIL_1]…");
  });
});

describe("elapsedText", () => {
  it("names seconds under a minute", () => {
    expect(elapsedText(0)).toBe("a few seconds");
    expect(elapsedText(5_000)).toBe("a few seconds");
    expect(elapsedText(12_000)).toBe("12 seconds");
    expect(elapsedText(40_000)).toBe("40 seconds");
  });

  it("names minutes under an hour, the singular for one", () => {
    expect(elapsedText(60_000)).toBe("1 minute");
    expect(elapsedText(119_000)).toBe("1 minute");
    expect(elapsedText(180_000)).toBe("3 minutes");
    expect(elapsedText(59 * 60_000)).toBe("59 minutes");
  });

  it("names hours under a day, with the minutes that are left", () => {
    expect(elapsedText(60 * 60_000)).toBe("1 hour");
    expect(elapsedText(2 * 60 * 60_000 + 60_000)).toBe("2 hours 1 minute");
    expect(elapsedText(3 * 60 * 60_000 + 25 * 60_000)).toBe("3 hours 25 minutes");
    expect(elapsedText(23 * 60 * 60_000)).toBe("23 hours");
  });

  it("names days from a day on, and reads a time ahead of the clock as now", () => {
    expect(elapsedText(24 * 60 * 60_000)).toBe("1 day");
    expect(elapsedText(3 * 24 * 60 * 60_000)).toBe("3 days");
    expect(elapsedText(-5_000)).toBe("a few seconds");
  });
});

describe("worksOf", () => {
  it("lists the running answer, the messages that wait and the turns that just ended, in that order", () => {
    expect(worksOf({ active: active(), next: [queued()], turns: [turn()] }, { now: NOW })).toEqual([
      { id: "turn-1", title: "List my open tasks", state: "running", answering: true, since: ago(3 * 60_000) },
      { id: "next-1", title: "What is a heron?", state: "waiting", since: ago(40_000) },
      { id: "1", title: "What time is my train?", state: "done", since: ago(60_000) },
    ]);
  });

  it("takes the state of Home as it is", () => {
    const state: HomeConversationState = {
      workspaceKey: "ws", conversation: null, turns: [], queue: [], active: active(),
      draft: { value: "", onDevice: false, attachmentIds: [], attachments: [], revision: 1 },
    };
    expect(worksOf(state, { now: NOW })).toHaveLength(1);
  });

  it("calls a turn that waits for a question of the user waiting, and one that is being stopped still running", () => {
    expect(worksOf({ active: active({ phase: "waiting" }), turns: [] }, { now: NOW })).toEqual([
      { id: "turn-1", title: "List my open tasks", state: "waiting", answering: true, doing: "waits for the user to allow something", since: ago(3 * 60_000) },
    ]);
    expect(worksOf({ active: active({ phase: "cancelling" }), turns: [] }, { now: NOW })).toEqual([
      { id: "turn-1", title: "List my open tasks", state: "running", doing: "is being stopped", since: ago(3 * 60_000) },
    ]);
  });

  it("lists every answer that is being made, the oldest first, with what was added to it and what it does now", () => {
    const works = worksOf({
      beside: [
        active({ id: "trip", message: "Plan a trip", additions: [{ id: "hotel", message: "Also a hotel" }], doing: { kind: "web" } }),
        active({ id: "gone", phase: "interrupted" }),
        active({ id: "tents", doing: { kind: "tool", name: "Notes" } }),
        active({ id: "papers", doing: { kind: "reading", count: 3 } }),
      ],
      active: active({ id: "story", partial: "Once " }),
    }, { now: NOW });
    expect(works.map(({ id, title, doing }) => [id, title, doing])).toEqual([
      ["trip", "Plan a trip Also a hotel", "searching the web"],
      ["tents", "List my open tasks", "using Notes"],
      ["papers", "List my open tasks", "reading 3 sources"],
      ["story", "List my open tasks", "writing its answer"],
    ]);
  });

  it("leaves out an answer that was interrupted, a message that goes into the running answer, and one that is held", () => {
    expect(worksOf({ active: active({ phase: "interrupted", end: "stopped" }), turns: [] }, { now: NOW })).toEqual([]);
    const works = worksOf({
      next: [queued({ id: "joins", state: "joining" }), queued({ id: "offline", state: "offline" }), queued({ id: "held", state: "held" })],
      turns: [],
    }, { now: NOW });
    // A held message does not wait to go out: what held it, such as an excluded word, may not be sent with another question.
    expect(works.map(({ id, state }) => [id, state])).toEqual([["offline", "waiting"]]);
  });

  it("keeps waiting messages in the order that they were sent", () => {
    const works = worksOf({ next: [queued({ id: "a" }), queued({ id: "b" }), queued({ id: "c" })], turns: [] }, { now: NOW });
    expect(works.map(({ id }) => id)).toEqual(["a", "b", "c"]);
  });

  it("lists only the turns that ended just now, newest first, and a time ahead of the clock as now", () => {
    const works = worksOf({
      turns: [
        turn({ id: 1, message: "old", createdAt: ago(JUST_ENDED_MS + 1) }),
        turn({ id: 2, message: "edge", createdAt: ago(JUST_ENDED_MS) }),
        turn({ id: 3, message: "newer", createdAt: ago(2 * 60_000) }),
        turn({ id: 4, message: "ahead", createdAt: ago(-5_000) }),
      ],
    }, { now: NOW });
    expect(works.map(({ id }) => id)).toEqual(["4", "3", "2"]);
  });

  it("says how an ended turn ended", () => {
    const works = worksOf({
      turns: [
        turn({ id: 1, unfinished: "stopped", createdAt: ago(30_000) }),
        turn({ id: 2, unfinished: "interrupted", createdAt: ago(60_000) }),
        turn({ id: 3, createdAt: ago(90_000) }),
      ],
    }, { now: NOW });
    expect(works.map(({ state }) => state)).toEqual(["stopped", "interrupted", "done"]);
  });

  it("leaves out what Solum wrote by itself, an imported turn, and a turn that has no id yet", () => {
    const works = worksOf({
      turns: [
        turn({ id: 1, message: "" }),
        turn({ id: 2, message: "   \n" }),
        turn({ id: 3, message: "from another app", imported: true }),
        turn({ id: undefined, message: "not kept" }),
      ],
    }, { now: NOW });
    expect(works).toEqual([]);
  });

  it("shows a title of a long request as one short line, with more of one that something can be added to", () => {
    const message = "Book\n\nthe train " + "to Stockholm ".repeat(40);
    for (const [works, length] of [[worksOf({ next: [queued({ message })] }, { now: NOW }), TITLE_CHARS], [worksOf({ active: active({ message }) }, { now: NOW }), RUNNING_CHARS]] as const) {
      expect(works[0]!.title.length).toBeGreaterThan(length - "Stockholm ".length);
      expect(works[0]!.title.length).toBeLessThanOrEqual(length);
      expect(works[0]!.title.endsWith("…")).toBe(true);
      expect(works[0]!.title.startsWith("Book the train")).toBe(true);
    }
  });

  it("has no work when there is none", () => {
    expect(worksOf({ turns: [] }, { now: NOW })).toEqual([]);
  });

  it("takes the values out of the whole message before cutting its title", () => {
    const message = "a".repeat(70) + "minsu.kim@example.com please";
    const hide = (text: string) => text.replace(/minsu\.kim@example\.com/gu, "[EMAIL_1]");
    expect(worksOf({ next: [queued({ message })] }, { now: NOW, hide })[0]!.title).toBe("a".repeat(70) + "[EMAIL_1]…");
    expect(worksOf({ next: [queued({ message })] }, { now: NOW })[0]!.title).toBe("a".repeat(70) + "minsu.kim…");
  });
});

describe("workListText", () => {
  it("writes the short list with the title, the state and since when", () => {
    const works = worksOf({ active: active(), next: [queued()], turns: [turn()] }, { now: NOW });
    expect(workListText(works, { now: NOW })).toBe([
      "Home work at 2026-12-31T12:45:00.000Z: 1 running, 1 waiting, 1 just ended.",
      '- running for 3 minutes: "List my open tasks"',
      '- waiting for 40 seconds: "What is a heron?"',
      '- done 1 minute ago: "What time is my train?"',
    ].join("\n"));
  });

  it("numbers only the answers that are being made, and says what each does now", () => {
    const works = worksOf({ beside: [active({ id: "a", phase: "waiting" }), active({ id: "b", message: "Plan a trip", doing: { kind: "web" } })], next: [queued()] }, { now: NOW });
    expect(workListText(works, { now: NOW, numbered: ["a", "b"] }).split("\n").slice(1)).toEqual([
      '- [2] running for 3 minutes, searching the web: "Plan a trip"',
      '- [1] waiting for 3 minutes, waits for the user to allow something: "List my open tasks"',
      '- waiting for 40 seconds: "What is a heron?"',
    ]);
    expect(workListText(works, { now: NOW })).not.toContain("[");
  });

  it("says that nothing is running, waiting or just ended when there is nothing", () => {
    expect(workListText([], { now: NOW })).toBe("Nothing is running, waiting or just ended on Home at 2026-12-31T12:45:00.000Z.");
  });

  it("names how a stopped or interrupted answer ended", () => {
    const works = worksOf({
      turns: [
        turn({ id: 1, message: "Book the train", unfinished: "stopped", createdAt: ago(5 * 60_000) }),
        turn({ id: 2, message: "Write the letter", unfinished: "interrupted", createdAt: ago(2 * 60_000) }),
      ],
    }, { now: NOW });
    expect(workListText(works, { now: NOW }).split("\n").slice(1)).toEqual([
      '- interrupted 2 minutes ago: "Write the letter"',
      '- stopped 5 minutes ago: "Book the train"',
    ]);
  });

  it("shows running before waiting before ended, whatever order it is given in", () => {
    const works = [
      { id: "3", title: "done one", state: "done" as const, since: ago(60_000) },
      { id: "2", title: "waiting one", state: "waiting" as const, since: ago(40_000) },
      { id: "1", title: "running one", state: "running" as const, since: ago(3 * 60_000) },
    ];
    expect(workListText(works, { now: NOW }).split("\n").slice(1)).toEqual([
      '- running for 3 minutes: "running one"',
      '- waiting for 40 seconds: "waiting one"',
      '- done 1 minute ago: "done one"',
    ]);
  });

  it("says that nothing is running with counts of zero when only ended work is there", () => {
    const text = workListText(worksOf({ turns: [turn()] }, { now: NOW }), { now: NOW });
    expect(text.split("\n")[0]).toBe("Home work at 2026-12-31T12:45:00.000Z: 0 running, 0 waiting, 1 just ended.");
  });

  it("stops at the last line and says how many were left out", () => {
    const works = worksOf({ next: Array.from({ length: MOST_LINES + 2 }, (_, index) => queued({ id: `n${index}`, message: `Question ${index}` })) }, { now: NOW });
    const lines = workListText(works, { now: NOW }).split("\n");
    expect(lines).toHaveLength(1 + MOST_LINES + 1);
    expect(lines.at(-1)).toBe("- and 2 more.");
    expect(lines[1]).toBe('- waiting for 40 seconds: "Question 0"');
  });
});

describe("homeWorksPrompt", () => {
  it("gives the same list to the prompt and one short line when there is nothing", () => {
    const works = worksOf({ active: active(), next: [queued()], turns: [turn()] }, { now: NOW });
    expect(homeWorksPrompt(works, { now: NOW })).toBe(workListText(works, { now: NOW }));
    // No time of the clock in the empty line: it is there only to say that nothing is going on.
    expect(homeWorksPrompt([], { now: NOW })).toBe("Nothing is running, waiting or just ended on Home.");
  });
});

describe("runningCall", () => {
  const works = worksOf({ beside: [active({ id: "a" }), active({ id: "b" }), active({ id: "c", phase: "cancelling" })], next: [queued()] }, { now: NOW }), numbered = ["a", "b", "c"];

  it("takes the number of an answer that is being made, and what the message does with it", () => {
    expect(runningCall(' {"running":2,"do":"add"} ', works, numbered)).toMatchObject({ work: { id: "b" }, does: "add" });
    expect(runningCall('{"running":1,"do":"stop"}', works, numbered)).toMatchObject({ work: { id: "a" }, does: "stop" });
  });

  it.each(['{"running":3,"do":"add"}', '{"running":0,"do":"add"}', '{"running":"1","do":"add"}', '{"running":1,"do":"delete"}', '{"running":1}', '{"running":1,"do":"add","answer":"Yes"}', '[1]', "null", 'Sure: {"running":1,"do":"stop"}', "You have three."])("takes nothing else: %s", (text) => {
    expect(runningCall(text, works, numbered)).toBeUndefined();
  });
});
