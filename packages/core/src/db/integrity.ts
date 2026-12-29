import type { DatabaseSync } from "node:sqlite";

/** Sanitized diagnostic; no paths, SQL, page details, record content, or raw exceptions are returned. */
export type DatabaseIntegrityResult =
  | { id: "database.integrity"; status: "pass"; message: "SQLite quick check found no structural problems."; durationMs: number }
  | { id: "database.integrity"; status: "fail"; message: "SQLite quick check found a database integrity problem or an unrecognized database format."; durationMs: number }
  | { id: "database.integrity"; status: "skipped"; message: "SQLite quick check could not complete. Check access, locks and compatibility before retrying."; durationMs: number };

/**
 * Check the main database of an already-open, caller-owned SQLite connection.
 * No opening/closing files, schema changes, checkpoint, repair or restore.
 * The caller controls its connection/lock policy; a read-only connection can pass.
 *
 * quick_check(1) stops after the first reported problem; it does not bound elapsed
 * time on large databases. It is not a comprehensive integrity_check, foreign-key
 * check, application/schema validation, or warranty against future corruption.
 * A caller must never replace a database based on a skipped diagnostic alone.
 */
export function checkDatabaseIntegrity(sqlite: Pick<DatabaseSync, "prepare">): DatabaseIntegrityResult {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const pass = (): DatabaseIntegrityResult => ({
    id: "database.integrity", status: "pass", message: "SQLite quick check found no structural problems.", durationMs: elapsed(),
  });
  const fail = (): DatabaseIntegrityResult => ({
    id: "database.integrity", status: "fail", message: "SQLite quick check found a database integrity problem or an unrecognized database format.", durationMs: elapsed(),
  });
  const skipped = (): DatabaseIntegrityResult => ({
    id: "database.integrity", status: "skipped", message: "SQLite quick check could not complete. Check access, locks and compatibility before retrying.", durationMs: elapsed(),
  });

  try {
    // SQLite reports exactly one "ok" row on success; anything else reported
    // as a nonempty diagnostic string is a structural problem.
    const rows = sqlite.prepare("PRAGMA main.quick_check(1)").all();
    if (rows.length === 1 && rows[0]?.quick_check === "ok") return pass();
    if (rows.some(row => typeof row.quick_check === "string" && row.quick_check !== "" && row.quick_check !== "ok")) return fail();
    // Unexpected/absent output is no proof of corruption or soundness.
    return skipped();
  } catch (error) {
    // Node sqlite exposes the numeric SQLite result code. Mask extended codes
    // to their primary code; SQLITE_CORRUPT=11, SQLITE_NOTADB=26. Do not guess
    // from exception text (which may contain private paths/SQL), or interpret
    // access/lock/I/O errors as proof of corruption.
    const code = typeof error === "object" && error !== null && "errcode" in error ? error.errcode : undefined;
    if (typeof code === "number" && Number.isInteger(code) && [11, 26].includes(code & 0xff)) return fail();
    return skipped();
  }
}
