import { describe, expect, it } from "vitest";
import {
  planReminderSync, reminderDraftOf, changedFields,
  type ReminderItem, type ReminderLink, type ReminderMapping, type ReminderTask,
} from "./reminders.js";

const T0 = "2026-12-29T06:00:00.000Z", T1 = "2026-12-29T07:00:00.000Z", T2 = "2026-12-29T08:00:00.000Z";
const mapping: ReminderMapping = { viewId: "tasks-work", provider: "apple-reminders", listId: "list-1" };
const task = (more: Partial<ReminderTask> = {}): ReminderTask => ({
  id: "task-1", viewId: "tasks-work", title: "Send the report", priority: "high", completed: false, updatedAt: T1, ...more,
});
const item = (more: Partial<ReminderItem> = {}): ReminderItem => ({
  provider: "apple-reminders", listId: "list-1", externalId: "ext-1", title: "Send the report", priority: "high", completed: false, updatedAt: T1, revision: "r1", ...more,
});
const link = (more: Partial<ReminderLink> = {}): ReminderLink => ({
  taskId: "task-1", provider: "apple-reminders", listId: "list-1", externalId: "ext-1",
  lastSyncedRevision: "r1", lastSyncedRemoteUpdatedAt: T1, lastSyncedTaskUpdatedAt: T1, lastSyncedAt: T1, ...more,
});
const plan = (over: Partial<Parameters<typeof planReminderSync>[0]> = {}) => planReminderSync({
  mappings: [mapping], tasks: [], links: [], items: [], ...over,
});

describe("reminders two-way sync planner", () => {
  it("creates a remote item once for a task in a mapped view, with the task id as its token", () => {
    const result = plan({ tasks: [task(), task({ id: "task-x", viewId: "unmapped" })] });
    expect(result.actions).toEqual([{
      kind: "create-remote", viewId: "tasks-work", provider: "apple-reminders", listId: "list-1", taskId: "task-1",
      draft: { title: "Send the report", priority: "high", completed: false }, clientToken: "task-1",
    }]);
    expect(result.counts["create-remote"]).toBe(1);
  });

  it("imports an unlinked remote item into its mapped view, and ignores other lists", () => {
    const result = plan({ items: [item(), item({ externalId: "ext-other", listId: "unmapped-list" }), item({ provider: "caldav" })] });
    expect(result.actions).toEqual([{
      kind: "import-local", viewId: "tasks-work", provider: "apple-reminders", listId: "list-1", externalId: "ext-1",
      fields: { title: "Send the report", priority: "high", completed: false }, revision: "r1", remoteUpdatedAt: T1,
    }]);
  });

  it("does nothing when neither side changed since the last sync", () => {
    const result = plan({ tasks: [task()], links: [link()], items: [item()] });
    expect(result.actions).toMatchObject([{ kind: "noop", taskId: "task-1", externalId: "ext-1", revision: "r1" }]);
    expect(result.counts.noop).toBe(1);
  });

  it("pushes only the local change when the remote side is unchanged, respecting the revision", () => {
    const result = plan({
      tasks: [task({ dueAt: "2026-12-30T09:00:00Z", alarmAt: "2026-12-30T08:30:00Z", notes: "Add the sums", updatedAt: T2 })],
      links: [link()], items: [item()],
    });
    expect(result.actions).toEqual([{
      kind: "update-remote", provider: "apple-reminders", listId: "list-1", taskId: "task-1", externalId: "ext-1", ifRevision: "r1",
      draft: { title: "Send the report", notes: "Add the sums", dueAt: "2026-12-30T09:00:00Z", alarmAt: "2026-12-30T08:30:00Z", priority: "high", completed: false },
    }]);
  });

  it("takes a deadline that is a whole day as it is, and no day that is none", () => {
    expect(plan({ tasks: [task({ dueAt: "2026-12-31", updatedAt: T2 })], links: [link()], items: [item()] }).actions).toMatchObject([{ kind: "update-remote", draft: { dueAt: "2026-12-31" } }]);
    expect(() => plan({ tasks: [task({ dueAt: "2026-13-41" })] })).toThrow(/ISO 8601/);
  });

  it("pulls only the remote change, including completion and priority, when the local side is unchanged", () => {
    const result = plan({
      tasks: [task()], links: [link()],
      items: [item({ title: "Send the final report", priority: "medium", completed: true, revision: "r2", updatedAt: T2 })],
    });
    expect(result.actions).toEqual([{
      kind: "update-local", taskId: "task-1", provider: "apple-reminders", listId: "list-1", externalId: "ext-1",
      fields: { title: "Send the final report", priority: "medium", completed: true }, revision: "r2", remoteUpdatedAt: T2,
    }]);
  });

  it("reports a conflict, never an overwrite, when both sides changed differently", () => {
    const local = task({ title: "Send the report today", updatedAt: T2 }), remote = item({ title: "Send the report tomorrow", revision: "r2", updatedAt: T2 });
    const result = plan({ tasks: [local], links: [link()], items: [remote] });
    expect(result.actions).toMatchObject([{ kind: "conflict", taskId: "task-1", externalId: "ext-1", reason: "both-changed" }]);
    expect(result.counts).toMatchObject({ conflict: 1, "update-remote": 0, "update-local": 0 });
  });

  it("treats both-changed with identical fields as already in sync", () => {
    const result = plan({ tasks: [task({ updatedAt: T2 })], links: [link()], items: [item({ revision: "r2", updatedAt: T2 })] });
    expect(result.actions).toMatchObject([{ kind: "noop", revision: "r2" }]);
  });

  it("does not resurrect or silently delete when a linked remote item is gone", () => {
    const result = plan({ tasks: [task()], links: [link()], items: [] });
    expect(result.actions).toMatchObject([{ kind: "conflict", taskId: "task-1", reason: "remote-missing" }]);
    expect(result.counts["create-remote"]).toBe(0);
  });

  it("adopts a remote item that carries the task id as its token instead of creating a duplicate", () => {
    const same = plan({ tasks: [task()], items: [item({ clientToken: "task-1" })] });
    expect(same.actions).toMatchObject([{ kind: "link-existing", taskId: "task-1", externalId: "ext-1", revision: "r1" }]);
    expect(same.counts).toMatchObject({ "create-remote": 0, "import-local": 0 });

    const different = plan({ tasks: [task()], items: [item({ clientToken: "task-1", title: "Changed elsewhere" })] });
    expect(different.actions).toMatchObject([{ kind: "conflict", taskId: "task-1", externalId: "ext-1", reason: "token-differs" }]);
    expect(different.counts).toMatchObject({ "create-remote": 0, "import-local": 0 });
  });

  it("proposes deleting a remote item only after the user approves, when its task is gone", () => {
    const result = plan({ tasks: [], links: [link()], items: [item()] });
    expect(result.actions).toEqual([{
      kind: "delete-remote", taskId: "task-1", provider: "apple-reminders", listId: "list-1", externalId: "ext-1", ifRevision: "r1", requiresApproval: true,
    }]);
  });

  it("emits nothing for a link whose provider list is no longer mapped", () => {
    expect(plan({ tasks: [], links: [link({ listId: "old-list" })], items: [item({ listId: "old-list" })] }).actions).toEqual([]);
  });

  it("never proposes deleting an orphan's linked item when that item's token names another task", () => {
    const result = plan({
      tasks: [task({ id: "task-2", title: "Other" })],
      links: [link({ taskId: "task-1", externalId: "ext-1" })],
      items: [item({ externalId: "ext-1", clientToken: "task-2", revision: "r2", updatedAt: T2, title: "Other" })],
    });
    expect(result.counts).toMatchObject({ "delete-remote": 0, conflict: 2, "create-remote": 0, "import-local": 0 });
    expect(result.actions).not.toContainEqual(expect.objectContaining({ kind: "delete-remote" }));
    expect(result.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "conflict", taskId: "task-1", externalId: "ext-1", reason: "token-differs" }),
      expect.objectContaining({ kind: "conflict", taskId: "task-2", externalId: "ext-1", reason: "token-differs" }),
    ]));
  });

  it("rejects ambiguous or malformed snapshots instead of guessing", () => {
    expect(() => plan({ items: [item(), item()] })).toThrow(/appears more than once/);
    expect(() => plan({ tasks: [task()], links: [link()], items: [item({ dueAt: "2026-12-30 09:00" })] })).toThrow(/ISO 8601/);
    expect(() => plan({ tasks: [task({ title: " " })] })).toThrow(/title/);
    expect(() => plan({ tasks: [task({ priority: "urgent" as never })] })).toThrow(/priority/);
    expect(() => plan({ tasks: [task(), task()] })).toThrow(/unique id/);
    expect(() => plan({ tasks: [task()], links: [link()], items: [item({ externalId: "ext-1" }), item({ listId: "list-1" })] })).toThrow(/more than once/);
    expect(() => plan({ mappings: [mapping, { viewId: "tasks-work", provider: "caldav", listId: "l2" }] })).toThrow(/mapped to more than one/);
    expect(() => plan({ mappings: [mapping, { ...mapping, viewId: "tasks-other" }] })).toThrow(/mapped more than once/);
    expect(() => plan({ items: [item({ provider: "unknown" as never })] })).toThrow(/provider/i);
  });

  it("does not let an older-timestamped change be overwritten after a clock rollback or restore", () => {
    const before = "2026-12-29T05:00:00.000Z", checkpoint = T1;
    // Local has a newer timestamp, remote changed with an older one and has no revision.
    const remoteOlder = plan({
      tasks: [task({ title: "Local edit", updatedAt: T2 })],
      links: [link({ lastSyncedRemoteUpdatedAt: checkpoint })],
      items: [item({ title: "Remote edit", updatedAt: before, revision: undefined })],
    });
    expect(remoteOlder.actions).toMatchObject([{ kind: "conflict", taskId: "task-1", externalId: "ext-1", reason: "both-changed" }]);
    expect(remoteOlder.counts).toMatchObject({ conflict: 1, "update-remote": 0, "update-local": 0 });

    // Local changed with an older timestamp, remote changed with a newer revision/time.
    const localOlder = plan({
      tasks: [task({ title: "Local edit", updatedAt: before })],
      links: [link()],
      items: [item({ title: "Remote edit", revision: "r2", updatedAt: T2 })],
    });
    expect(localOlder.actions).toMatchObject([{ kind: "conflict", taskId: "task-1", externalId: "ext-1", reason: "both-changed" }]);
    expect(localOlder.counts).toMatchObject({ conflict: 1, "update-remote": 0, "update-local": 0 });
  });

  it("treats a stale link whose remote item names another task as a conflict, never overwriting or duplicating", () => {
    const result = plan({
      tasks: [task({ id: "task-1" }), task({ id: "task-2", title: "Other" })],
      links: [link({ taskId: "task-1", externalId: "ext-1" })],
      items: [item({ externalId: "ext-1", clientToken: "task-2", revision: "r2", updatedAt: T2, title: "Other" })],
    });
    expect(result.counts).toMatchObject({ conflict: 2, "update-remote": 0, "create-remote": 0, "import-local": 0 });
    expect(result.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "conflict", taskId: "task-1", externalId: "ext-1", reason: "token-differs" }),
      expect.objectContaining({ kind: "conflict", taskId: "task-2", externalId: "ext-1", reason: "token-differs" }),
    ]));
  });

  it("reports a conflict when fields differ without any proven direction (equal markers or clock set back)", () => {
    const result = plan({ tasks: [task()], links: [link()], items: [item({ title: "Changed elsewhere" })] });
    expect(result.actions).toMatchObject([{ kind: "conflict", taskId: "task-1", externalId: "ext-1", reason: "ambiguous-change" }]);
    expect(result.counts).toMatchObject({ conflict: 1, noop: 0, "update-local": 0, "update-remote": 0 });
  });

  it("cannot be tricked by separator-like characters inside provider or list ids", () => {
    const mappingNul: ReminderMapping = { viewId: "v1", provider: "caldav", listId: "list-1" };
    const task1: ReminderTask = { id: "task-1", viewId: "v1", title: "Send the report", priority: "high", completed: false, updatedAt: T2 };
    const linkOther: ReminderLink = { taskId: "task-1", provider: "caldav", listId: "list-1\u0000nested", externalId: "x", lastSyncedRevision: "r1", lastSyncedRemoteUpdatedAt: T1, lastSyncedTaskUpdatedAt: T1, lastSyncedAt: T1 };
    const remote: ReminderItem = { provider: "caldav", listId: "list-1", externalId: "nested\u0000x", title: "Send the report", priority: "high", completed: false, updatedAt: T1, revision: "rm", clientToken: "other-task" };
    const result = planReminderSync({ mappings: [mappingNul], tasks: [task1], links: [linkOther], items: [remote] });
    // The alias link belongs to an unmapped list and must not touch the mapped remote item; the token owner is absent, so the item imports.
    expect(result.actions).toMatchObject([{ kind: "import-local", viewId: "v1", provider: "caldav", listId: "list-1", externalId: "nested\u0000x" }]);
    expect(result.counts).toMatchObject({ "import-local": 1, "update-remote": 0, conflict: 0 });
  });

  it("compares and builds drafts without leaking local ids or touching unrelated fields", () => {
    expect(changedFields({ title: "a", priority: "none", completed: false }, { title: "a", priority: "none", completed: true })).toEqual(["completed"]);
    expect(reminderDraftOf(task({ notes: "", dueAt: "2026-12-30T09:00:00+01:00" } as never))).toEqual({
      title: "Send the report", notes: "", dueAt: "2026-12-30T09:00:00+01:00", priority: "high", completed: false,
    });
    expect(plan({ tasks: [task()] }).counts).toEqual({ "create-remote": 1, "update-remote": 0, "update-local": 0, "import-local": 0, "link-existing": 0, "delete-remote": 0, conflict: 0, noop: 0 });
  });
});
