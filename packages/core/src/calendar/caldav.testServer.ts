import http from "node:http";

export const PASSWORD = "made-up-app-password";
const escaped = (text: string) => text.replace(/[&<>]/g, (sign) => `&#${sign.charCodeAt(0)};`).replace(/\r/g, "&#13;");

/** A made-up CalDAV server with a calendar, one that can only be read, and another one. */
export class FakeServer {
  files = new Map<string, { etag: string; text: string; at: number }>();
  removed = new Map<string, number>();
  asked: string[] = [];
  clock = 1;
  /** With `sync-collection`, or with the list of all files and their ETags. */
  syncs = true;
  /** Whether it says which version a file is that was just written. */
  tells = true;
  privileges: string | null = "<d:all/>";
  before: (key: string, res: http.ServerResponse) => boolean = () => false;
  after: (key: string, res: http.ServerResponse) => boolean = () => false;
  readonly server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = req.url!, kind = body.match(/<\w:(sync-collection|calendar-multiget)/)?.[1] ?? req.method!, key = `${kind} ${path}`;
    this.asked.push(key);
    if (this.before(key, res)) return;
    const send = (status: number, text = "", headers = {}) => { if (this.after(key, res)) return; res.writeHead(status, headers); res.end(text); };
    if (req.headers.authorization !== `Basic ${Buffer.from(`ann:${PASSWORD}`).toString("base64")}`) return send(401);
    const multi = (inner: string) => send(207, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${inner}</d:multistatus>`);
    const one = (href: string, props: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`, gone = (href: string) => `<d:response><d:href>${href}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
    if (path === "/") return multi(one(path, "<d:current-user-principal><d:href>/p/</d:href></d:current-user-principal>"));
    if (path === "/p/") return multi(one(path, "<c:calendar-home-set><d:href>/c/</d:href></c:calendar-home-set>"));
    const may = (all: string | null) => (all === null ? "" : `<d:current-user-privilege-set>${all.replace(/<d:[\w-]+\/>/g, "<d:privilege>$&</d:privilege>")}</d:current-user-privilege-set>`), type = "<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>";
    const list = (href: string, name: string, rights: string | null) => one(href, `${type}<d:displayname>${name}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>${may(rights)}`);
    if (path === "/c/") return multi(list("/c/work/", "Work", this.privileges) + list("/c/shared/", "Shared", "<d:read/>") + list("/c/home/", "Home", null));
    const files = [...this.files].filter(([href]) => href.startsWith(path)), etags = (some: [string, { etag: string }][]) => some.map(([href, { etag }]) => one(href, `<d:getetag>${escaped(etag)}</d:getetag><d:resourcetype/>`)).join("");
    if (kind === "PROPFIND" && req.headers.depth === "1") return multi(one(path, type) + etags(files));
    if (kind === "PROPFIND") return multi(one(path, may(path === "/c/shared/" ? "<d:read/>" : this.privileges) + (this.syncs ? `<d:sync-token>t${this.clock}</d:sync-token><d:supported-report-set><d:supported-report><d:report><d:sync-collection/></d:report></d:supported-report></d:supported-report-set>` : "")));
    if (kind === "sync-collection") {
      const since = Number(/<D:sync-token>t?(\d*)</.exec(body)![1] || 0);
      return multi(etags(files.filter(([, { at }]) => at > since)) + (since ? [...this.removed].filter(([href, at]) => at > since && href.startsWith(path)).map(([href]) => gone(href)).join("") : "") + `<d:sync-token>t${this.clock}</d:sync-token>`);
    }
    if (kind === "calendar-multiget") return multi([...body.matchAll(/<D:href>(.*?)<\/D:href>/g)].map(([, href]) => { const file = this.files.get(href!); return file ? one(href!, `<d:getetag>${escaped(file.etag)}</d:getetag><c:calendar-data>${escaped(file.text)}</c:calendar-data>`) : gone(href!); }).join(""));
    const file = this.files.get(path);
    if (req.headers["if-match"] ? req.headers["if-match"] !== file?.etag : kind === "PUT" ? req.headers["if-none-match"] !== "*" || file : true) return send(412);
    if (kind === "DELETE") { this.drop(path); return send(204); }
    if (kind !== "PUT" || req.headers["content-type"] !== "text/calendar; charset=utf-8") return send(400);
    this.write(path, body);
    send(file ? 204 : 201, "", this.tells ? { ETag: this.files.get(path)!.etag } : {});
  });
  write(path: string, text: string) { this.removed.delete(path); this.files.set(path, { etag: `"${++this.clock}"`, text, at: this.clock }); }
  put(name: string, text: string) { this.write(`/c/work/${name}.ics`, text); }
  drop(path: string) { this.files.delete(path); this.removed.set(path, ++this.clock); }
  lose(...names: string[]) { for (const name of names) this.drop(`/c/work/${name}.ics`); }
  text(name: string) { return this.files.get(`/c/work/${name}.ics`)?.text; }
  get writes() { return this.asked.filter((key) => /^(PUT|DELETE)/.test(key)); }
  get url() { return `http://127.0.0.1:${(this.server.address() as { port: number }).port}/`; }
}
