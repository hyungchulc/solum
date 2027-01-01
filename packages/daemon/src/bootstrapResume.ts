import { createHash, randomUUID } from "node:crypto";

type Snapshot = {
  workspaceKey: string;
  recordsRevision?: string;
  recordsUnchanged?: true;
};
type Mark = {
  workspaceKey: string;
  recordsRevision: string;
  resumeRevision: string;
  hashes: Map<string, string>;
};

// Revisions are opaque, scoped to a single open database, and never contain
// record contents. Active windows can hold slightly different snapshots.
const marks = new WeakMap<object, Mark[]>();
const recordsFields = new Set(["workspaceKey", "recordsRevision", "recordsUnchanged", "records", "captures"]);

export function bootstrapResume<T extends Snapshot>(db: object, seen: unknown, snapshot: T) {
  const { workspaceKey, recordsRevision } = snapshot;
  if (!recordsRevision) return snapshot;
  const recent = (marks.get(db) ?? []).filter(mark =>
    mark.workspaceKey === workspaceKey && mark.recordsRevision === recordsRevision);
  const hashes = new Map<string, string>();
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined || recordsFields.has(key)) continue;
    // A dashboard's evaluation time changes on every read, even if every
    // widget is identical. Keep the original observation time in that case.
    const comparable = key === "evaluatedDashboards" && Array.isArray(value)
      ? value.map(({ evaluatedAt: _, ...dashboard }) => dashboard)
      : value;
    hashes.set(key, createHash("sha256").update(JSON.stringify(comparable)).digest("base64"));
  }
  const base = snapshot.recordsUnchanged && recent.find(mark => mark.resumeRevision === seen);
  const same = recent.find(mark => mark.hashes.size === hashes.size
    && [...hashes].every(([key, value]) => mark.hashes.get(key) === value));
  const resumeRevision = same?.resumeRevision ?? randomUUID();
  if (!same) {
    recent.unshift({ workspaceKey, recordsRevision, resumeRevision, hashes });
    marks.set(db, recent.slice(0, 8));
  }

  // Only an exact records snapshot may omit fields. A new daemon, a write
  // or an unknown base gets a normal bootstrap, including all status fields.
  if (!base) return { ...snapshot, resumeRevision };
  const changed = Object.fromEntries(Object.entries(snapshot).filter(([key]) =>
    hashes.has(key) && hashes.get(key) !== base.hashes.get(key)));
  const removed = [...base.hashes.keys()].filter(key => !hashes.has(key));
  return { workspaceKey, recordsRevision, resumeRevision, resumeFrom: base.resumeRevision, changed, removed };
}
