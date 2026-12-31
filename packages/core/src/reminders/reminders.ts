// Reminders integration — provider contract and pure two-way sync planner (#144, first slice).
//
// Nothing here talks to Reminders, CalDAV, Google Tasks or Microsoft To Do (CalDAV: `calendar/tasks.ts`). This file defines what every provider
// adapter must offer and decides, from a snapshot of local tasks, links and remote items, which changes to make.
// It does no I/O, writes nothing and sends nothing. A provider adapter does the calls and the caller records the new
// links. Deletes are only ever proposed for the user to approve.

export const REMINDER_PROVIDERS = ["apple-reminders", "caldav", "google-tasks", "microsoft-to-do"] as const;
export type ReminderProviderId = typeof REMINDER_PROVIDERS[number];

export const REMINDER_PRIORITIES = ["none", "low", "medium", "high"] as const;
export type ReminderPriority = typeof REMINDER_PRIORITIES[number];

/** The fields that go both ways. Undefined means "not set"; an empty string is not a value. */
export interface ReminderFields {
  title: string;
  notes?: string;
  /** ISO 8601 instant or date-time, kept as given after validation, or `YYYY-MM-DD` for a day without a time. */
  dueAt?: string;
  /** ISO 8601 instant of the alarm, when one is set. */
  alarmAt?: string;
  /** Alarms that count from the due date, in minutes before it, as the property `alarms` of a record has them. */
  alarms?: string;
  priority: ReminderPriority;
  completed: boolean;
}

/** One list of a provider. Only lists mapped in Settings are synced. */
export interface ReminderList {
  provider: ReminderProviderId;
  id: string;
  name: string;
}

/** One reminder as the provider has it. */
export interface ReminderItem extends ReminderFields {
  provider: ReminderProviderId;
  /** Stable id inside the provider and list: the same item keeps it across syncs. */
  externalId: string;
  listId: string;
  /** Provider's version token for the item (ETag, revision, ...), when it gives one. */
  revision?: string;
  /** When the provider last changed the item. */
  updatedAt: string;
  /** The task id Solum sent when it created the item, so an item created before a crash is adopted, not duplicated. */
  clientToken?: string;
}

/** A One DB task record, as far as reminders are concerned. */
export interface ReminderTask extends ReminderFields {
  id: string;
  /** The One DB view or list this task belongs to. A mapping binds it to one provider list. */
  viewId: string;
  updatedAt: string;
}

/** A task already bound to one remote item. */
export interface ReminderLink {
  taskId: string;
  provider: ReminderProviderId;
  listId: string;
  externalId: string;
  /** What was last seen on the remote side: its revision, or its updatedAt when it has no revision. */
  lastSyncedRevision?: string;
  lastSyncedRemoteUpdatedAt?: string;
  /** The task's updatedAt when it was last in sync. */
  lastSyncedTaskUpdatedAt?: string;
  /** When the last sync of this link ran. */
  lastSyncedAt: string;
}

/** Settings: which local view mirrors which provider list. */
export interface ReminderMapping {
  viewId: string;
  provider: ReminderProviderId;
  listId: string;
}

export interface ReminderSyncInput {
  mappings: readonly ReminderMapping[];
  tasks: readonly ReminderTask[];
  links: readonly ReminderLink[];
  /** Every remote item of the mapped lists. Items in other lists are ignored. */
  items: readonly ReminderItem[];
}

/** A change the provider adapter makes. */
export interface ReminderDraft extends ReminderFields {}

export type ReminderSyncAction =
  | { kind: "create-remote"; viewId: string; provider: ReminderProviderId; listId: string; taskId: string; draft: ReminderDraft; clientToken: string }
  | { kind: "update-remote"; provider: ReminderProviderId; listId: string; taskId: string; externalId: string; draft: ReminderDraft; ifRevision?: string }
  | { kind: "update-local"; taskId: string; provider: ReminderProviderId; listId: string; externalId: string; fields: ReminderFields; revision?: string; remoteUpdatedAt: string }
  | { kind: "import-local"; viewId: string; provider: ReminderProviderId; listId: string; externalId: string; fields: ReminderFields; revision?: string; remoteUpdatedAt: string }
  | { kind: "link-existing"; taskId: string; provider: ReminderProviderId; listId: string; externalId: string; revision?: string; remoteUpdatedAt: string; taskUpdatedAt: string }
  | { kind: "delete-remote"; taskId: string; provider: ReminderProviderId; listId: string; externalId: string; ifRevision?: string; requiresApproval: true }
  | { kind: "conflict"; taskId?: string; viewId?: string; provider: ReminderProviderId; listId: string; externalId?: string; reason: "both-changed" | "remote-missing" | "token-differs" | "ambiguous-change"; local?: ReminderFields; remote?: ReminderFields }
  | { kind: "noop"; taskId: string; provider: ReminderProviderId; listId: string; externalId: string; revision?: string; remoteUpdatedAt: string; taskUpdatedAt: string };

export interface ReminderSyncPlan {
  actions: ReminderSyncAction[];
  counts: Record<ReminderSyncAction["kind"], number>;
}

/** A provider adapter. Implementations only; the planner never calls it. */
export interface ReminderProvider {
  readonly id: ReminderProviderId;
  listLists(signal?: AbortSignal): Promise<ReminderList[]>;
  listItems(listId: string, signal?: AbortSignal): Promise<ReminderItem[]>;
  /** `clientToken` is the task id; the provider stores it when it can so a retry after a crash adopts the created item. */
  createItem(listId: string, draft: ReminderDraft, options: { clientToken: string; signal?: AbortSignal }): Promise<ReminderItem>;
  updateItem(listId: string, externalId: string, draft: ReminderDraft, options: { ifRevision?: string; signal?: AbortSignal }): Promise<ReminderItem>;
  deleteItem(listId: string, externalId: string, options: { ifRevision?: string; signal?: AbortSignal }): Promise<void>;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
function iso(value: unknown, field: string): string {
  if (typeof value !== "string" || !ISO.test(value) || Number.isNaN(Date.parse(value))) throw new TypeError(`${field} must be an ISO 8601 date-time with a zone.`);
  return value;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const optionalIso = (value: unknown, field: string): string | undefined => (value === undefined ? undefined : iso(value, field));

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  return value;
}

function checkPriority(value: unknown): ReminderPriority {
  if (typeof value !== "string" || !(REMINDER_PRIORITIES as readonly string[]).includes(value)) throw new TypeError(`priority must be one of: ${REMINDER_PRIORITIES.join(", ")}.`);
  return value as ReminderPriority;
}

function fieldsOf(value: ReminderFields, label: string): ReminderFields {
  const title = text(value.title, `${label}.title`).trim();
  if (!title) throw new TypeError(`${label}.title must not be empty.`);
  const notes = value.notes === undefined ? undefined : text(value.notes, `${label}.notes`);
  // A deadline can be a whole day, which is no moment in any zone.
  const dueAt = typeof value.dueAt === "string" && DAY.test(value.dueAt) && !Number.isNaN(Date.parse(value.dueAt)) ? value.dueAt : optionalIso(value.dueAt, `${label}.dueAt`);
  const alarmAt = optionalIso(value.alarmAt, `${label}.alarmAt`);
  const alarms = value.alarms === undefined ? undefined : text(value.alarms, `${label}.alarms`);
  if (typeof value.completed !== "boolean") throw new TypeError(`${label}.completed must be true or false.`);
  return { title, ...(notes !== undefined && { notes }), ...(dueAt && { dueAt }), ...(alarmAt && { alarmAt }), ...(alarms && { alarms }), priority: checkPriority(value.priority), completed: value.completed };
}

/** Which fields differ, so a conflict or an update says what changed and nothing else is touched. */
export function changedFields(local: ReminderFields, remote: ReminderFields): (keyof ReminderFields)[] {
  const keys: (keyof ReminderFields)[] = ["title", "notes", "dueAt", "alarmAt", "alarms", "priority", "completed"];
  return keys.filter((key) => (local[key] ?? null) !== (remote[key] ?? null));
}

const sameFields = (a: ReminderFields, b: ReminderFields) => changedFields(a, b).length === 0;

/** Ambiguity-free composite key: JSON tuple encoding, so a separator inside an id can never alias another pair. */
const tupleKey = (...parts: string[]) => JSON.stringify(parts);
const mappingKey = ({ provider, listId }: Pick<ReminderMapping, "provider" | "listId">) => tupleKey(provider, listId);

function validate(input: ReminderSyncInput) {
  const mappings = new Map<string, ReminderMapping>(), mappedViews = new Set<string>();
  for (const mapping of input.mappings) {
    if (!(REMINDER_PROVIDERS as readonly string[]).includes(mapping.provider)) throw new TypeError(`Unknown reminder provider: ${String(mapping.provider)}.`);
    text(mapping.viewId, "mapping.viewId"); text(mapping.listId, "mapping.listId");
    if (!mapping.viewId.trim() || !mapping.listId.trim()) throw new TypeError("A mapping needs a viewId and a listId.");
    if (mappings.has(mappingKey(mapping))) throw new TypeError(`The provider list ${mapping.provider}/${mapping.listId} is mapped more than once.`);
    if (mappedViews.has(mapping.viewId)) throw new TypeError(`The view ${mapping.viewId} is mapped to more than one reminder list.`);
    mappings.set(mappingKey(mapping), mapping); mappedViews.add(mapping.viewId);
  }

  const tasks = new Map<string, ReminderTask>();
  for (const task of input.tasks) {
    const id = text(task.id, "task.id");
    if (!id.trim() || tasks.has(id)) throw new TypeError(`Every task needs a unique id: ${id}.`);
    text(task.viewId, "task.viewId");
    iso(task.updatedAt, `task ${id}.updatedAt`);
    tasks.set(id, { ...task, ...fieldsOf(task, `task ${id}`) });
  }

  const links = new Map<string, ReminderLink>(), linkedRemote = new Set<string>();
  for (const link of input.links) {
    const taskId = text(link.taskId, "link.taskId"), externalId = text(link.externalId, "link.externalId");
    if (!(REMINDER_PROVIDERS as readonly string[]).includes(link.provider)) throw new TypeError(`Unknown reminder provider: ${String(link.provider)}.`);
    if (!externalId.trim()) throw new TypeError("A link needs an externalId.");
    iso(link.lastSyncedAt, `link ${taskId}.lastSyncedAt`);
    if (link.lastSyncedRemoteUpdatedAt !== undefined) iso(link.lastSyncedRemoteUpdatedAt, `link ${taskId}.lastSyncedRemoteUpdatedAt`);
    if (link.lastSyncedTaskUpdatedAt !== undefined) iso(link.lastSyncedTaskUpdatedAt, `link ${taskId}.lastSyncedTaskUpdatedAt`);
    if (links.has(taskId)) throw new TypeError(`Task ${taskId} is linked more than once.`);
    const remoteKey = tupleKey(link.provider, link.listId, externalId);
    if (linkedRemote.has(remoteKey)) throw new TypeError(`Remote item ${link.provider}/${link.listId}/${externalId} is linked to more than one task.`);
    links.set(taskId, link); linkedRemote.add(remoteKey);
  }

  const items = new Map<string, ReminderItem>();
  for (const item of input.items) {
    if (!(REMINDER_PROVIDERS as readonly string[]).includes(item.provider)) throw new TypeError(`Unknown reminder provider: ${String(item.provider)}.`);
    const externalId = text(item.externalId, "item.externalId");
    if (!externalId.trim()) throw new TypeError("A remote item needs an externalId.");
    text(item.listId, "item.listId");
    iso(item.updatedAt, `item ${externalId}.updatedAt`);
    const itemFields = fieldsOf(item, `item ${externalId}`);
    const key = tupleKey(item.provider, item.listId, externalId);
    // Two items with one id in one list are ambiguous; importing either could duplicate the other.
    if (items.has(key)) throw new TypeError(`Remote item ${item.provider}/${item.listId}/${externalId} appears more than once.`);
    items.set(key, { ...item, ...itemFields });
  }
  return { mappings, tasks, links, items, linkedRemote };
}

function draftOf(fields: ReminderFields): ReminderDraft {
  return { ...fields };
}

/** The fields as a provider should hold them for this task, without the local-only ids. */
export function reminderDraftOf(task: ReminderFields): ReminderDraft {
  return draftOf(fieldsOf(task, "task"));
}

/**
 * Plans one sync pass. No change is sent twice, no remote item becomes two tasks, and a change on both sides is a
 * conflict for the user, never a silent overwrite. Links whose task is gone propose a delete that needs approval.
 */
export function planReminderSync(input: ReminderSyncInput): ReminderSyncPlan {
  const { mappings, tasks, links, items, linkedRemote } = validate(input);
  const actions: ReminderSyncAction[] = [];
  const inScope = (item: ReminderItem) => mappings.has(mappingKey(item));
  const itemKey = (provider: ReminderProviderId, listId: string, externalId: string) => tupleKey(provider, listId, externalId);

  // Every token claim in a mapped list, linked or not: a stale link to an item whose token names another task must
  // be a conflict, not an overwrite or a second create. Two items claiming one task are ambiguous input.
  const tokenClaims = new Map<string, ReminderItem[]>();
  for (const item of items.values()) {
    if (!inScope(item) || item.clientToken === undefined) continue;
    const claims = tokenClaims.get(item.clientToken) ?? [];
    claims.push(item); tokenClaims.set(item.clientToken, claims);
    if (claims.length > 1) throw new TypeError(`Remote items claim the same task ${item.clientToken}: ${claims.map((entry) => entry.externalId).join(", ")}.`);
  }
  const adopted = new Set<string>(), imported = new Set<string>();
  const tokenItemAt = (taskId: string, mappingFor: ReminderMapping) => (tokenClaims.get(taskId) ?? []).find((item) =>
    mappingKey(item) === mappingKey(mappingFor) && !linkedRemote.has(itemKey(item.provider, item.listId, item.externalId)));

  for (const mapping of mappings.values()) {
    for (const task of tasks.values()) {
      if (task.viewId !== mapping.viewId) continue;
      const link = links.get(task.id);
      const local = fieldsOf(task, `task ${task.id}`);
      if (!link) {
        const tokenItem = tokenItemAt(task.id, mapping);
        if (tokenItem && tokenClaims.has(task.id)) {
          adopted.add(itemKey(tokenItem.provider, tokenItem.listId, tokenItem.externalId));
          const remote = fieldsOf(tokenItem, `item ${tokenItem.externalId}`);
          if (sameFields(local, remote)) {
            actions.push({ kind: "link-existing", taskId: task.id, provider: mapping.provider, listId: mapping.listId, externalId: tokenItem.externalId,
              ...(tokenItem.revision !== undefined && { revision: tokenItem.revision }), remoteUpdatedAt: tokenItem.updatedAt, taskUpdatedAt: task.updatedAt });
          } else {
            actions.push({ kind: "conflict", taskId: task.id, provider: mapping.provider, listId: mapping.listId, externalId: tokenItem.externalId, reason: "token-differs", local, remote });
          }
          continue;
        }
        // A token claim in another list, or on an item already linked to another task: never create a second copy.
        const elsewhere = tokenClaims.get(task.id)?.[0];
        if (elsewhere) {
          actions.push({ kind: "conflict", taskId: task.id, provider: elsewhere.provider, listId: elsewhere.listId, externalId: elsewhere.externalId, reason: "token-differs", local, remote: fieldsOf(elsewhere, `item ${elsewhere.externalId}`) });
          continue;
        }
        actions.push({ kind: "create-remote", viewId: mapping.viewId, provider: mapping.provider, listId: mapping.listId, taskId: task.id, draft: draftOf(local), clientToken: task.id });
        continue;
      }

      if (link.provider !== mapping.provider || link.listId !== mapping.listId) {
        // The task moves to another view, or its view got another mapping: the old link is not this list's.
        continue;
      }
      const remote = items.get(itemKey(link.provider, link.listId, link.externalId));
      if (!remote) {
        actions.push({ kind: "conflict", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId, reason: "remote-missing", local });
        continue;
      }
      const remoteFields = fieldsOf(remote, `item ${remote.externalId}`);
      // The linked item says it belongs to another task: the link is stale or wrong. Nothing is overwritten or duplicated.
      if (remote.clientToken !== undefined && remote.clientToken !== task.id) {
        actions.push({ kind: "conflict", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId, reason: "token-differs", local, remote: remoteFields });
        continue;
      }
      // Marker inequality, not "newer than": a clock set back or a restored older timestamp still means the side changed,
      // and both sides having changed becomes a conflict instead of letting one overwrite the other.
      const localChanged = link.lastSyncedTaskUpdatedAt === undefined ? true : Date.parse(task.updatedAt) !== Date.parse(link.lastSyncedTaskUpdatedAt);
      const remoteChanged = link.lastSyncedRevision !== undefined && remote.revision !== undefined
        ? remote.revision !== link.lastSyncedRevision
        : link.lastSyncedRemoteUpdatedAt === undefined ? true : Date.parse(remote.updatedAt) !== Date.parse(link.lastSyncedRemoteUpdatedAt);

      if (!localChanged && !remoteChanged) {
        if (sameFields(local, remoteFields)) {
          actions.push({ kind: "noop", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId,
            ...(remote.revision !== undefined && { revision: remote.revision }), remoteUpdatedAt: remote.updatedAt, taskUpdatedAt: task.updatedAt });
        } else {
          // Neither marker proves a direction (same timestamp tick, a clock set back, or a revision the provider reused).
          actions.push({ kind: "conflict", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId, reason: "ambiguous-change", local, remote: remoteFields });
        }
      } else if (localChanged && !remoteChanged) {
        if (sameFields(local, remoteFields)) {
          actions.push({ kind: "noop", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId,
            ...(remote.revision !== undefined && { revision: remote.revision }), remoteUpdatedAt: remote.updatedAt, taskUpdatedAt: task.updatedAt });
        } else {
          actions.push({ kind: "update-remote", provider: link.provider, listId: link.listId, taskId: task.id, externalId: link.externalId, draft: draftOf(local),
            ...(remote.revision !== undefined && { ifRevision: remote.revision }) });
        }
      } else if (!localChanged && remoteChanged) {
        if (sameFields(local, remoteFields)) {
          actions.push({ kind: "noop", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId,
            ...(remote.revision !== undefined && { revision: remote.revision }), remoteUpdatedAt: remote.updatedAt, taskUpdatedAt: task.updatedAt });
        } else {
          actions.push({ kind: "update-local", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId,
            fields: remoteFields, ...(remote.revision !== undefined && { revision: remote.revision }), remoteUpdatedAt: remote.updatedAt });
        }
      } else if (sameFields(local, remoteFields)) {
        actions.push({ kind: "noop", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId,
          ...(remote.revision !== undefined && { revision: remote.revision }), remoteUpdatedAt: remote.updatedAt, taskUpdatedAt: task.updatedAt });
      } else {
        actions.push({ kind: "conflict", taskId: task.id, provider: link.provider, listId: link.listId, externalId: link.externalId, reason: "both-changed", local, remote: remoteFields });
      }
    }
  }

  // Links whose local task is gone: removing the remote item is proposed for approval; nothing is deleted here.
  for (const link of links.values()) {
    if (tasks.has(link.taskId)) continue;
    const mapping = mappings.get(mappingKey(link));
    if (!mapping) continue;
    const remote = items.get(itemKey(link.provider, link.listId, link.externalId));
    if (!remote) continue;
    // Never propose deleting an item that says it belongs to another task, even with approval.
    if (remote.clientToken !== undefined && remote.clientToken !== link.taskId) {
      actions.push({ kind: "conflict", taskId: link.taskId, provider: link.provider, listId: link.listId, externalId: link.externalId, reason: "token-differs", remote: fieldsOf(remote, `item ${remote.externalId}`) });
      continue;
    }
    actions.push({ kind: "delete-remote", taskId: link.taskId, provider: link.provider, listId: link.listId, externalId: link.externalId,
      ...(remote.revision !== undefined && { ifRevision: remote.revision }), requiresApproval: true });
  }

  // Remote items in mapped lists that have no link and no task claiming them become local tasks, once.
  for (const item of items.values()) {
    if (!inScope(item)) continue;
    const key = itemKey(item.provider, item.listId, item.externalId);
    if (linkedRemote.has(key) || adopted.has(key) || imported.has(key)) continue;
    if (item.clientToken !== undefined) {
      const owner = tasks.get(item.clientToken);
      // Owned by a task that is not in this view (or has a link elsewhere): leave it for that task's sync.
      if (owner) continue;
    }
    imported.add(key);
    const mapping = mappings.get(mappingKey(item))!;
    actions.push({ kind: "import-local", viewId: mapping.viewId, provider: item.provider, listId: item.listId, externalId: item.externalId,
      fields: fieldsOf(item, `item ${item.externalId}`), ...(item.revision !== undefined && { revision: item.revision }), remoteUpdatedAt: item.updatedAt });
  }

  // Tasks in views that are not mapped are not synced; no action is emitted for them.

  const counts = { "create-remote": 0, "update-remote": 0, "update-local": 0, "import-local": 0, "link-existing": 0, "delete-remote": 0, conflict: 0, noop: 0 } as Record<ReminderSyncAction["kind"], number>;
  for (const action of actions) counts[action.kind]++;
  return { actions, counts };
}
