import { createHash, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import vm from "node:vm";
import { SHEET_COLUMNS, SHEET_SECRET, SHEET_TAB } from "./agentSheetScript.js";
import type { SheetHosts } from "./agentSheetClient.js";

// Only for tests: a sheet, and a Google on 127.0.0.1 that runs the real script against it. It knows no more of Google than what the
// documentation says and what others have seen (docs/integrations/agent-inbox.md).

type Column = typeof SHEET_COLUMNS[number];
interface Cell { shown: string; formula: string; text: boolean }
const empty = (): Cell => ({ shown: "", formula: "", text: false });

/** Reads what is put into a cell as a sheet does, at its worst: a "=" is a formula also in a cell for plain text. */
function put(cell: Cell, value: unknown) {
  if (typeof value !== "string") throw new Error("The script has to write text.");
  cell.formula = "";
  if (value.length > 50_000) throw new Error("Your input contains more than the maximum of 50000 characters in a single cell.");
  if (value.startsWith("=")) { cell.formula = value; cell.shown = "#NAME?"; }
  else if (value.startsWith("'")) cell.shown = value.slice(1);
  else if (!cell.text && /^\s*[+-]?\d+(\.0+)?\s*$/.test(value)) cell.shown = String(Number(value));
  else cell.shown = value;
}

export class FakeTab {
  cells: Cell[][] = [];
  most = 1_000;

  at(row: number, column: number): Cell { return (this.cells[row] ??= [])[column] ??= empty(); }
  getLastRow() { return this.cells.findLastIndex((row) => row?.some((cell) => cell?.shown || cell?.formula)) + 1; }
  getLastColumn() { return Math.max(0, ...Array.from(this.cells, (row) => (row ?? []).findLastIndex((cell) => cell?.shown || cell?.formula) + 1)); }
  getMaxRows() { return this.most; }
  insertRowsAfter(_after: number, count: number) { this.most += count; }
  setFrozenRows() {}

  getRange(row: number, column: number, rows = 1, columns = 1) {
    if (![row, column, rows, columns].every((number) => Number.isInteger(number) && number > 0) || row + rows - 1 > this.most) throw new Error("The coordinates of the range are outside the dimensions of the sheet.");
    const each = <T>(work: (cell: Cell, r: number, c: number) => T) => Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => work(this.at(row - 1 + r, column - 1 + c), r, c)));
    const range = {
      getDisplayValues: () => each((cell) => cell.shown),
      getFormulas: () => each((cell) => cell.formula),
      setNumberFormat: (format: string) => { each((cell) => { cell.text = format === "@"; }); return range; },
      setValue: (value: unknown) => { each((cell) => put(cell, value)); return range; },
      setValues: (values: unknown[][]) => {
        if (values.length !== rows || values.some((line) => line.length !== columns)) throw new Error("The number of values does not match the range.");
        each((cell, r, c) => put(cell, values[r]![c]));
        return range;
      },
      clearContent: () => { each((cell) => { cell.shown = cell.formula = ""; }); return range; },
    };
    return range;
  }
}

/** The sheet of the user, and what an agent or anybody else does in it by hand. */
export class FakeSheet {
  tabs = new Map<string, FakeTab>();
  get tab() { return this.tabs.get(SHEET_TAB)!; }
  private column(name: Column) { return this.tab.cells[0]!.findIndex((cell) => cell?.shown === name); }

  /** The rows below the names, as anybody sees them. */
  rows(): Record<Column, string>[] {
    return this.tab.cells.slice(1, this.tab.getLastRow()).map((_, row) => Object.fromEntries(SHEET_COLUMNS.map((name) => [name, this.tab.at(row + 1, this.column(name)).shown])) as Record<Column, string>);
  }
  /** Counted from 0, like `rows`. */
  write(row: number, values: Partial<Record<Column, string>>) {
    for (const [name, value] of Object.entries(values)) put(this.tab.at(row + 1, this.column(name as Column)), value);
  }
  all(): string { return JSON.stringify([...this.tabs.values()].map((tab) => tab.cells)); }
}

export interface FakeRequest { do: string; [name: string]: unknown }

export class FakeGoogle {
  /** What each web app has got, without the secret and the sheet. */
  requests: FakeRequest[] = [];
  /** Everything that came to the address of the answers. */
  fetched: { method: string; headers: http.IncomingHttpHeaders; url: string }[] = [];
  secrets: Record<string, string> = {};
  /** How the next requests go wrong, one after the other. "lost": the script ran, but nobody hears of it. */
  faults: ("page" | "missing" | "sign_in" | "elsewhere" | "lost" | "lost_answer" | "slow" | "junk" | "huge" | "error" | "busy" | null)[] = [];
  /** Before the script runs, also when Solum no longer waits for it. */
  before?: (request: FakeRequest) => unknown;
  /** After the script has run, and before Solum gets the answer. */
  between?: (request: FakeRequest) => unknown;
  private readonly apps = new Map<string, { script: string; sheet: FakeSheet; id: string }>();
  private readonly answers = new Map<string, string>();
  private readonly servers = [http.createServer((req, res) => void this.script(req, res)), http.createServer((req, res) => this.answer(req, res))];
  private busy = false;

  async start(): Promise<void> {
    await Promise.all(this.servers.map((server) => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))));
  }
  async close(): Promise<void> {
    await Promise.all(this.servers.map((server) => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); }));
  }
  get hosts(): SheetHosts {
    const [script, answers] = this.servers.map((server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    return { script: script!, answers: answers! };
  }

  /** What the user does by hand: puts the text into a project and deploys it. */
  deploy(deployment: string, script: string, id: string, sheet = new FakeSheet()): FakeSheet {
    this.apps.set(deployment, { script, sheet, id });
    return sheet;
  }

  /** Runs `doPost` of the text. */
  run(deployment: string, body: string, call: "doPost" | "doGet" = "doPost"): string {
    const { script, sheet, id } = this.apps.get(deployment)!;
    const services = {
      SpreadsheetApp: {
        openById: (asked: string) => {
          if (asked !== id) throw new Error("You do not have permission to access the requested document.");
          return { getSheetByName: (name: string) => sheet.tabs.get(name) ?? null, insertSheet: (name: string) => { const tab = new FakeTab(); sheet.tabs.set(name, tab); return tab; } };
        },
        flush() {},
      },
      LockService: { getScriptLock: () => ({ tryLock: () => !this.busy, releaseLock() {} }) },
      PropertiesService: { getScriptProperties: () => ({ getProperty: (name: string) => name === SHEET_SECRET ? this.secrets[deployment] ?? null : null }) },
      Utilities: {
        DigestAlgorithm: { SHA_256: "sha256" }, Charset: { UTF_8: "utf8" },
        // Signed bytes, as Java has them.
        computeDigest: (algorithm: string, text: string, charset: BufferEncoding) => [...new Int8Array(createHash(algorithm).update(text, charset).digest())],
        base64Encode: (bytes: number[]) => Buffer.from(Int8Array.from(bytes).buffer).toString("base64"),
      },
      ContentService: { MimeType: { JSON: "json" }, createTextOutput: (text: string) => ({ text, setMimeType() { return this; } }) },
    };
    const context = vm.createContext(services);
    vm.runInContext(script, context);
    return (vm.runInContext(call, context) as (event: object) => { text: string })({ postData: { contents: body, type: "application/json" } }).text;
  }

  private async script(req: http.IncomingMessage, res: http.ServerResponse) {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    const fault = this.faults.shift(), deployment = /^\/macros\/s\/([\w-]+)\/exec$/.exec(req.url!)?.[1];
    const page = (status: number, text: string) => { res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" }); res.end(`<!DOCTYPE html><html><title>Error</title><body>${text}</body></html>`); };
    const to = (location: string) => { res.writeHead(302, { Location: location, "Content-Type": "text/html; charset=UTF-8" }); res.end("<HTML><TITLE>Moved Temporarily</TITLE></HTML>"); };
    if (fault === "missing" || !deployment || !this.apps.has(deployment)) return page(404, "Sorry, unable to open the file at this time.");
    if (fault === "page") return page(200, "Service invoked too many times for one day.");
    if (fault === "sign_in") return to("https://accounts.google.com/ServiceLogin?continue=x");
    if (fault === "elsewhere") return to("https://evil.example/macros/echo?user_content_key=x");
    if (fault === "slow") return;
    const { secret: _, sheet: __, ...request } = JSON.parse(body) as FakeRequest;
    this.requests.push(request);
    await this.before?.(request);
    this.busy = fault === "busy";
    let answer: string;
    try { answer = this.run(deployment, body); } finally { this.busy = false; }
    await this.between?.(request);
    if (fault === "lost") return void req.socket.destroy();
    if (fault === "junk") answer = `{"ok":true,"secret":"${secretIn(body)}"`;
    if (fault === "error") answer = JSON.stringify({ solum: 1, ok: false, error: "failed", detail: `Exception: ${secretIn(body)}` });
    if (fault === "huge") answer = "x".repeat(9_000_000);
    const key = randomUUID();
    this.answers.set(key, fault === "lost_answer" ? "" : answer);
    to(`${this.hosts.answers}/macros/echo?user_content_key=${key}&lib=x`);
  }

  /** Each answer is there once, and only for a GET. */
  private answer(req: http.IncomingMessage, res: http.ServerResponse) {
    this.fetched.push({ method: req.method!, headers: req.headers, url: req.url! });
    const key = new URL(req.url!, "http://x").searchParams.get("user_content_key") ?? "", text = this.answers.get(key);
    this.answers.delete(key);
    if (text === "") { req.socket.destroy(); return; }
    if (req.method !== "GET" || text === undefined) { res.writeHead(req.method === "GET" ? 404 : 405); res.end("<html>Page Not Found</html>"); return; }
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(text);
  }
}

const secretIn = (body: string) => (JSON.parse(body) as { secret: string }).secret;
