// Crash locations for telemetry (#170).
//
// A place kept for telemetry is either a relative path inside Solum's own code (`core/src/foo.ts:12:3`) or one of the
// fixed words `outside`, `node` and `unknown`. Anything else — an absolute path, a home folder, a path with a user
// name or an email in it, a Windows path, a file URL, a relative path that climbs out with `..` — becomes `outside`.
// No home folder prefix is stripped and kept: the whole path is dropped, so no user name can survive in a fragment.

const OUTSIDE = new Set(["outside", "node", "unknown"]);
const SOLUM_ROOTS = new Set(["core", "daemon", "desktop", "native", "scripts", "apps"]);
const SEGMENT = /^[A-Za-z0-9_.-]{1,80}$/;
const TRAILING = /^(.*?)((?::\d{1,7}){1,2})$/;
const UNSAFE = /[\s@?#%*<>"'`|]/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A path and line from a stack or an error log, scrubbed to an allowlisted place. Never throws. */
export function scrubCrashLocation(raw: unknown): string {
  if (typeof raw !== "string") return "outside";
  const text = raw.trim();
  if (!text || text.length > 512) return "outside";
  if (OUTSIDE.has(text)) return text;
  // Drop a wrapper such as `at foo (` or `(...)`, and take a trailing :line:col if there is one.
  const match = TRAILING.exec(text);
  let pathPart = match ? match[1]! : text;
  pathPart = pathPart.trim().replace(/^at\s+[^(]*\(/, "").replace(/^\(/, "").replace(/\)$/, "").replaceAll("\\", "/");
  const suffix = match ? match[2]! : "";
  // Absolute paths, home-relative paths, Windows drives and URLs are never kept.
  if (!pathPart || pathPart.startsWith("/") || pathPart.startsWith("~") || pathPart.startsWith("file:") || /^[A-Za-z]:\//.test(pathPart)) return "outside";
  if (UNSAFE.test(pathPart) || CONTROL.test(pathPart)) return "outside";
  const segments = pathPart.split("/");
  if (segments.some((segment) => !SEGMENT.test(segment) || segment === "." || segment === "..")) return "outside";
  if (!SOLUM_ROOTS.has(segments[0]!) || segments.length < 2) return "outside";
  return pathPart + suffix;
}

/** True when a stored place is already one of the allowlisted forms. */
export const isScrubbedCrashLocation = (value: unknown): value is string =>
  typeof value === "string" && scrubCrashLocation(value) === value;
