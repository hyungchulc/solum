import { told } from "../texts.js";
import { SHEET_COLUMNS, SHEET_LIMITS, SHEET_SECRET, SHEET_TAB, SHEET_VERSION } from "./agentSheetScript.js";

/** What stands in a row, as the sheet shows it. Anybody with access can have written any of it. */
export interface SeenRow {
  id: string;
  /** How often the ID is there. The texts are empty unless it is once. */
  count: number;
  /** Of everything that stands under the ID, uncut. The script changes nothing that no longer has it. */
  print: string;
  task: string; status: string; progress: string; answer: string; answerId: string; formula: boolean;
}

export type SheetRequest = { do: "hello" } | { do: "look"; ids: string[] } | { do: "put"; rows: { id: string; task: string; attempt: number }[] }
  | { do: "mark"; marks: { id: string; status: string; print: string }[] } | { do: "clear"; rows: { id: string; print: string }[] };

/** What a request needs: where the web app is, what it wants to hear, and the sheet that it has to be for. */
export interface SheetAccess { sheet: string; deployment: string; secret: string }

export const SHEET_CLIENT_LIMITS = {
  /** A script can take a while to begin, and it waits up to 10 seconds for another run of itself. */
  timeoutMs: 45_000,
  answer: 8_000_000,
} as const;

/** Where the web app is, and where Google has its answers. Only a test gives others. */
export interface SheetHosts { script: string; answers: string }
const GOOGLE: SheetHosts = { script: "https://script.google.com", answers: "https://script.googleusercontent.com" };

/** The ID in the link of a Google Sheet. */
export function sheetId(link: string): string {
  const id = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,100})(?:[/?#]\S*)?$/.exec(link.trim())?.[1];
  if (!id) throw told(TypeError, "Give the link of a Google Sheet. It starts with https://docs.google.com/spreadsheets/d/.");
  return id;
}

/** The ID in the address of the web app, also in the forms with an organization or the number of an account. Only this is kept, so that no other address can ever be called. */
export function deploymentId(link: string): string {
  const id = /^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|a\/[\w.-]+\/macros|macros(?:\/u\/\d+)?)\/s\/([\w-]{20,200})\/exec$/.exec(link.trim())?.[1];
  if (!id) throw told(TypeError, "Give the address of the web app that Google shows. It starts with https://script.google.com/macros/s/ and ends with /exec.");
  return id;
}

/** What is wrong is known, so it is not the network. */
class SheetProblem extends Error {}

const tab = SHEET_TAB;
const page = () => told(SheetProblem, "Google answered with a page instead of the script. A limit of Google may be reached, the web app may not be open to “Anyone”, or the script may have a problem.");
const signIn = () => told(SheetProblem, "Google asks for a sign-in at this address. Deploy the web app so that “Anyone” has access.");
const REFUSALS: Record<string, () => Error> = {
  no_secret: () => told(Error, "The script does not have the secret yet. Add it in the settings of the script project, under Script properties, as {name}.", { name: SHEET_SECRET }),
  secret: () => told(Error, "The script has another secret. Make a new one here, and put it into the script properties."),
  sheet: () => told(Error, "The script is for another sheet. Copy it again, and deploy it as a new version."),
  busy: () => told(Error, "The script is busy with another request."),
  no_tab: () => told(Error, "The tab “{tab}” is gone from the sheet. Switch the sheet off and on again to make a new one.", { tab }),
  columns: () => told(Error, "The first row of the tab “{tab}” has to have each of these names once: {names}.", { tab, names: SHEET_COLUMNS.join(", ") }),
  rows: () => told(Error, "The tab “{tab}” has more than {count} rows. Delete some that are not in use.", { tab, count: SHEET_LIMITS.rows }),
};

/**
 * Talks to the web app of the user. Google answers a POST with a redirect to another host, where a GET without the secret gets the
 * answer, and it answers with 200 or a page whatever went wrong. So only an answer that the script itself has made counts.
 */
export class SheetClient {
  constructor(private readonly hosts: SheetHosts = GOOGLE) {}

  async ask({ sheet, deployment, secret }: SheetAccess, request: SheetRequest, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const timeout = AbortSignal.timeout(SHEET_CLIENT_LIMITS.timeoutMs), either = signal ? AbortSignal.any([timeout, signal]) : timeout;
    let raw: string;
    try {
      const first = await fetch(`${this.hosts.script}/macros/s/${deployment}/exec`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...request, sheet, secret }), redirect: "manual", signal: either });
      await first.body?.cancel();
      const location = first.headers.get("location");
      if (first.status === 404 || first.status === 410) throw told(SheetProblem, "There is no web app at this address. Copy it again from Google, from Deploy > Manage deployments.");
      if (first.status === 401 || first.status === 403) throw signIn();
      if (first.status < 300 || first.status > 399 || !location) throw page();
      const next = URL.canParse(location) ? new URL(location) : undefined;
      if (next?.hostname === "accounts.google.com") throw signIn();
      if (next?.origin !== this.hosts.answers || next.username || next.password) throw told(SheetProblem, "The address leads somewhere else than to the answers of Google, so Solum stopped.");
      const second = await fetch(next, { redirect: "error", signal: either });
      if (second.status !== 200) { await second.body?.cancel(); throw page(); }
      raw = await read(second);
    } catch (error) {
      if (error instanceof SheetProblem) throw error;
      signal?.throwIfAborted();
      // The cause is left out, because it can hold the address.
      throw timeout.aborted ? told(Error, "Google did not answer in time.") : told(Error, "Google cannot be reached. Check the network.");
    }
    let answer: Record<string, unknown> | undefined;
    // Whatever comes back, the secret is in none of it.
    try { answer = JSON.parse(raw.replaceAll(secret, "…")) as Record<string, unknown>; } catch { /* A page. */ }
    if (!answer || typeof answer !== "object" || !("solum" in answer)) throw page();
    if (answer.solum !== SHEET_VERSION) throw told(Error, "The script is from another version of Solum. Copy it again, and deploy it as a new version.");
    if (answer.ok === true) return answer;
    const known = typeof answer.error === "string" && Object.hasOwn(REFUSALS, answer.error) ? REFUSALS[answer.error] : undefined;
    throw known?.() ?? told(Error, "The script could not do it: {reason}", { reason: String(answer.detail ?? answer.error).slice(0, 300) });
  }

  async look(access: SheetAccess, ids: string[], signal?: AbortSignal): Promise<{ rows: Map<string, SeenRow>; waiting: string[] }> {
    const { rows, waiting } = await this.ask(access, { do: "look", ids }, signal), seen = new Map<string, SeenRow>(), asked = new Set(ids);
    const text = (value: unknown) => typeof value === "string" ? value : "";
    for (const row of list(rows) as Record<string, unknown>[]) {
      const id = text(row?.id);
      if (!asked.has(id) || !Number.isInteger(row.count)) continue;
      seen.set(id, { id, count: row.count as number, print: text(row.print), task: text(row.task), status: text(row.status), progress: text(row.progress), answer: text(row.answer), answerId: text(row.answerId), formula: row.formula === true });
    }
    // Not to be mistaken for a sheet without the rows.
    if (seen.size !== asked.size) throw page();
    return { rows: seen, waiting: list(waiting).map(text) };
  }

  /** Those of them that the script has dealt with. */
  async change(access: SheetAccess, request: Extract<SheetRequest, { do: "put" | "mark" | "clear" }>, signal?: AbortSignal): Promise<string[]> {
    const answer = await this.ask(access, request, signal), ids = (request.do === "mark" ? request.marks : request.rows).map(({ id }) => id);
    const done = new Set(list(answer[{ put: "there", mark: "marked", clear: "cleared" }[request.do]]));
    return ids.filter((id) => done.has(id));
  }
}

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

async function read(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [], reader = response.body?.getReader();
  let size = 0;
  for (let part = await reader?.read(); part?.value; part = await reader!.read()) {
    size += part.value.length;
    if (size > SHEET_CLIENT_LIMITS.answer) { await reader!.cancel(); throw page(); }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
