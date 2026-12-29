/** How often each device has changed something, by the id of the device. No clock is in it, so a wrong one does no harm. */
export type Version = Record<string, number>;
export type Order = "same" | "newer" | "older" | "both";

/** What `a` is to `b`. "both" means that each has a change that the other has not seen. */
export function compare(a: Version, b: Version): Order {
  const more = Object.keys(a).some((id) => a[id]! > (b[id] ?? 0)), less = Object.keys(b).some((id) => b[id]! > (a[id] ?? 0));
  return more ? (less ? "both" : "newer") : less ? "older" : "same";
}

export const merged = (a: Version, b: Version): Version =>
  Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].sort().map((id) => [id, Math.max(a[id] ?? 0, b[id] ?? 0)]));

export const bumped = (version: Version, device: string): Version => ({ ...version, [device]: (version[device] ?? 0) + 1 });
