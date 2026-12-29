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
    expect(activity.projects).toEqual([]);
    expect(activity.recent).toEqual([]);
  });

  it("only claims a project is running for a linked actual background worker and only shows actual recent work",()=>{
    const startedAt="2026-12-29T00:00:00Z",finishedAt="2026-12-29T00:00:02Z";
    const item={agent:"Fixture",task:"Website refresh",startedAt,status:"running" as const};
    const activity=assembleLiveActivity([
      {...item,id:"linked",kind:"task_worker",projectId:"p1",projectMatch:"link",actuallyStarted:true},
      {...item,id:"guess",kind:"inbox",task:"Quarterly planning"},
      {...item,id:"wait",kind:"task_worker",projectId:"p2",projectMatch:"link",status:"waiting"},
    ],[
      {...item,id:"chat",kind:"chat",status:"done",finishedAt},
      {...item,id:"unstarted",kind:"task_worker",status:"cancelled",finishedAt},
      {...item,id:"executed",kind:"task_worker",status:"done",actuallyStarted:true,finishedAt},
      {...item,id:"job",kind:"job",status:"failed",finishedAt},
      {...item,id:"proposal",kind:"task",status:"cancelled",finishedAt},
    ],projects);
    expect(activity.projects).toEqual([projects[0]]);
    expect(activity.recent.map(x=>x.id)).toEqual(["executed","job"]);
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
