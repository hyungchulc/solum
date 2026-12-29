import { describe, expect, it } from "vitest";
import { assembleLiveActivity, clipTask, LiveBoard, projectOf } from "./liveActivity.js";

const projects = [
  { id: "p1", title: "Website refresh" },
  { id: "p2", title: "Quarterly planning" },
];

describe("live activity", () => {
  it("clips a long task to one line", () => {
    expect(clipTask("  hello   world  ")).toBe("hello world");
    expect(clipTask("x".repeat(200)).endsWith("…")).toBe(true);
    expect(clipTask("x".repeat(200)).length).toBe(160);
  });

  it("matches the longest project title named in the task", () => {
    expect(projectOf("Notes for Website refresh copy", [{ id: "a", title: "Website" }, { id: "b", title: "Website refresh" }])?.id).toBe("b");
    expect(projectOf("Unrelated chat", projects)).toBeUndefined();
  });

  it("groups running work by project and keeps unassigned work together", () => {
    const activity = assembleLiveActivity([
      { id: "1", kind: "chat", agent: "claude", task: "Draft copy for Website refresh", status: "running", startedAt: "2026-12-29T00:00:00Z" },
      { id: "2", kind: "inbox", agent: "Pickle", task: "Book a table", status: "waiting", startedAt: "2026-12-29T00:00:01Z" },
      { id: "3", kind: "job", agent: "Solum", task: "Nightly Memory Maintenance", status: "running", startedAt: "2026-12-29T00:00:02Z" },
    ], [
      { id: "4", kind: "chat", agent: "codex", task: "Done already", status: "done", startedAt: "2026-12-29T00:00:00Z", finishedAt: "2026-12-29T00:00:03Z" },
    ], projects);
    expect(activity.running).toBe(2);
    expect(activity.waiting).toBe(1);
    expect(activity.groups.map((group) => [group.title, group.items.map((item) => item.id)])).toEqual([
      ["Website refresh", ["1"]],
      ["", ["2", "3"]],
    ]);
    expect(activity.projects).toEqual(projects);
    expect(activity.recent).toMatchObject([{ id: "4", status: "done" }]);
  });

  it("keeps a finish on the board and drops a wait", () => {
    const board = new LiveBoard();
    const chat = board.begin({ kind: "chat", agent: "claude", task: "Plan the week", status: "running" });
    const wait = board.begin({ kind: "chat", agent: "claude", task: "Queued later", status: "running" });
    board.update(chat, { status: "waiting", task: "Allow the calendar tool" });
    expect(board.current()).toMatchObject([{ id: chat, status: "waiting", task: "Allow the calendar tool" }, { id: wait }]);
    board.end(chat, "done");
    board.end(wait, "waiting");
    expect(board.current()).toEqual([]);
    expect(board.recent()).toMatchObject([{ id: chat, status: "done" }]);
  });

  it("keeps a finish only for a few minutes", () => {
    const board = new LiveBoard();
    const chat = board.begin({ kind: "chat", agent: "claude", task: "Plan the week", status: "running" });
    const at = Date.parse("2026-12-29T00:00:00Z");
    board.end(chat, "done", new Date(at));
    expect(board.recent(at + 60_000)).toMatchObject([{ id: chat, status: "done" }]);
    expect(board.recent(at + 10 * 60_000)).toMatchObject([{ id: chat, status: "done" }]);
    expect(board.recent(at + 10 * 60_000 + 1)).toEqual([]);
  });
});
