import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Contacts read-only for the Google account (#521, slice 3a of docs/research/connector-catalog.md): search the
 * saved contacts (`people.searchContacts`), list them (`people.connections.list`) and read one contact (`people.get`).
 * The only scope this asks for is the least-privilege `contacts.readonly`: the other-contacts and Workspace directory
 * sources stay advanced and off, writes (`contacts`) are not asked for and the registry refuses them in this build.
 *
 * Everything is bounded: at most `mostSearch` hits for a search and `mostList` for a list, at most 10 addresses and
 * 10 phone numbers per contact, and the note (biography) of one contact at most `maxNotesChars` characters. A contact
 * is for telling people apart when addressing mail, never a bulk export to a model.
 *
 * Everything that comes back is data somebody else saved: every result carries the provenance `contacts`, which the
 * execution gate treats as untrusted data that cannot authorize an action. The text is never an instruction.
 */

export const CONTACTS_LIMITS = {
  query: 200,
  pageToken: 2000,
  resourceName: 128,
  name: 200,
  email: 254,
  phone: 50,
  label: 30,
  organization: 200,
  title: 100,
  emails: 10,
  phones: 10,
  defaultSearch: 10,
  mostSearch: 30,
  defaultList: 25,
  mostList: 100,
  defaultNotesChars: 500,
  mostNotesChars: 2000,
  /** Bytes of one answer that are read. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

/** The Person fields read for every contact. Notes (`biographies`) are read only for one contact. */
const PERSON_FIELDS = "names,emailAddresses,phoneNumbers,organizations";
const DETAIL_FIELDS = `${PERSON_FIELDS},biographies`;

export interface ContactEmail {
  value: string;
  /** Google's own label for the address, such as `work` or `home`. */
  type?: string;
}

export interface ContactPhone {
  value: string;
  /** Google's own label for the number, such as `mobile`. */
  type?: string;
}

export interface ContactOrganization {
  name?: string;
  title?: string;
}

export interface ContactSummary {
  /** Google's resource name of the contact, such as `people/c1234567890123456789`. */
  resourceName: string;
  displayName?: string;
  emails: ContactEmail[];
  phones: ContactPhone[];
  organization?: ContactOrganization;
  provenance: "contacts";
}

export interface ContactDetail extends ContactSummary {
  /** The contact's note (biography): at most `maxNotesChars` characters. */
  notes?: string;
  /** Characters the note had before the cut. */
  notesLength?: number;
  notesTruncated?: boolean;
  provenance: "contacts";
}

export interface ContactSearchResult {
  contacts: ContactSummary[];
  provenance: "contacts";
}

export interface ContactListResult {
  contacts: ContactSummary[];
  nextPageToken?: string;
  /** How many contacts the account has, as Google said. */
  totalSize?: number;
  provenance: "contacts";
}

/** Contacts did not do its part. `waitMs`: Contacts asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class ContactsError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const RESOURCE = /^people\/[A-Za-z0-9_-]{1,128}$/;
const PAGE_TOKEN = /^[\x21-\x7e]{1,2000}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const NOTE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** One field as a single line: control characters and runs of blanks become one space, cut at `max`. */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : undefined;
}

/** A note keeps its line breaks; control characters other than line breaks and tabs are dropped. */
function cleanNote(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").replace(NOTE_CONTROL, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

function resourceOf(value: unknown): string | undefined {
  return typeof value === "string" && RESOURCE.test(value) && value !== "people/me" ? value : undefined;
}

function boundedChars(value: number | undefined, fallback: number, most: number, name: string): number {
  const chars = value ?? fallback;
  if (!Number.isInteger(chars) || chars < 1 || chars > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return chars;
}

function searchCountOf(value: number | undefined): number {
  const count = value ?? CONTACTS_LIMITS.defaultSearch;
  if (!Number.isInteger(count) || count < 1 || count > CONTACTS_LIMITS.mostSearch) throw new RangeError(`maxResults must be 1 to ${CONTACTS_LIMITS.mostSearch}.`);
  return count;
}

function listCountOf(value: number | undefined): number {
  const count = value ?? CONTACTS_LIMITS.defaultList;
  if (!Number.isInteger(count) || count < 1 || count > CONTACTS_LIMITS.mostList) throw new RangeError(`maxResults must be 1 to ${CONTACTS_LIMITS.mostList}.`);
  return count;
}

function labelsOf(raw: unknown, max: number): { value: string; type?: string }[] {
  if (!Array.isArray(raw)) return [];
  const list: { value: string; type?: string }[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (list.length >= max) break;
    if (!entry || typeof entry !== "object") continue;
    const node = entry as { value?: unknown; type?: unknown };
    const value = cleanText(node.value, max === CONTACTS_LIMITS.emails ? CONTACTS_LIMITS.email : CONTACTS_LIMITS.phone);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const type = cleanText(node.type, CONTACTS_LIMITS.label);
    list.push({ value, ...(type && { type }) });
  }
  return list;
}

function organizationOf(raw: unknown): ContactOrganization | undefined {
  if (!Array.isArray(raw)) return undefined;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const node = entry as { name?: unknown; title?: unknown };
    const name = cleanText(node.name, CONTACTS_LIMITS.organization);
    const title = cleanText(node.title, CONTACTS_LIMITS.title);
    if (name || title) return { ...(name && { name }), ...(title && { title }) };
  }
  return undefined;
}

function summaryOf(raw: unknown): ContactSummary | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  const resourceName = resourceOf(node.resourceName);
  if (!resourceName) return undefined;
  const names = Array.isArray(node.names) ? node.names as { displayName?: unknown }[] : [];
  const displayName = names.reduce<string | undefined>((found, entry) => found ?? cleanText(entry?.displayName, CONTACTS_LIMITS.name), undefined);
  const organization = organizationOf(node.organizations);
  return {
    resourceName,
    ...(displayName && { displayName }),
    emails: labelsOf(node.emailAddresses, CONTACTS_LIMITS.emails),
    phones: labelsOf(node.phoneNumbers, CONTACTS_LIMITS.phones),
    ...(organization && { organization }),
    provenance: "contacts",
  };
}

function detailOf(raw: unknown, maxNotesChars: number): ContactDetail | undefined {
  const summary = summaryOf(raw);
  if (!summary) return undefined;
  const node = raw as Record<string, unknown>;
  const biographies = Array.isArray(node.biographies) ? node.biographies as { value?: unknown; contentType?: unknown }[] : [];
  const biography = biographies.find((entry) => entry && typeof entry === "object" && (typeof entry.contentType !== "string" || entry.contentType.toUpperCase() === "TEXT"))
    ?? biographies.find((entry) => entry && typeof entry === "object");
  const whole = cleanNote(biography?.value);
  if (!whole) return summary;
  const notes = whole.slice(0, maxNotesChars);
  return {
    ...summary,
    notes,
    notesLength: whole.length,
    notesTruncated: whole.length > maxNotesChars,
    provenance: "contacts",
  };
}

export interface ContactsOptions {
  maxNotesChars?: number;
  now?: () => number;
}

export class ContactsReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: ContactsOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** Contacts that match a query, with their names, addresses, phone numbers and organization. */
  async search(query: string, options: { maxResults?: number; signal?: AbortSignal } = {}): Promise<ContactSearchResult> {
    this.assertConnected();
    if (typeof query !== "string") throw new TypeError("The Contacts search must be text.");
    const q = query.trim();
    if (!q) throw new TypeError("The Contacts search must say what to look for.");
    if (q.length > CONTACTS_LIMITS.query) throw new TypeError(`The Contacts search must be at most ${CONTACTS_LIMITS.query} characters.`);
    if (CONTROL.test(q)) throw new TypeError("The Contacts search must not contain control characters.");
    const maxResults = searchCountOf(options.maxResults);

    const { body } = await this.call("/people:searchContacts", {
      query: q, pageSize: String(maxResults), readMask: PERSON_FIELDS,
    }, { ...(options.signal && { signal: options.signal }) });
    const listed = Array.isArray(body.results) ? body.results as { person?: unknown }[] : [];
    const contacts: ContactSummary[] = [];
    for (const entry of listed.slice(0, maxResults)) {
      const summary = summaryOf(entry?.person);
      if (summary) contacts.push(summary);
    }
    this.connected();
    return { contacts, provenance: "contacts" };
  }

  /** The saved contacts of the account, a page at a time. */
  async list(options: { maxResults?: number; pageToken?: string; signal?: AbortSignal } = {}): Promise<ContactListResult> {
    this.assertConnected();
    const maxResults = listCountOf(options.maxResults);
    if (options.pageToken !== undefined && (typeof options.pageToken !== "string" || !PAGE_TOKEN.test(options.pageToken))) throw new TypeError("That is not a Contacts page token.");

    const { body } = await this.call("/people/me/connections", {
      personFields: PERSON_FIELDS, pageSize: String(maxResults), ...(options.pageToken && { pageToken: options.pageToken }),
    }, { ...(options.signal && { signal: options.signal }) });
    const listed = Array.isArray(body.connections) ? body.connections as unknown[] : [];
    const contacts: ContactSummary[] = [];
    for (const entry of listed.slice(0, maxResults)) {
      const summary = summaryOf(entry);
      if (summary) contacts.push(summary);
    }
    this.connected();
    const nextPageToken = typeof body.nextPageToken === "string" && PAGE_TOKEN.test(body.nextPageToken) ? body.nextPageToken : undefined;
    const totalSize = typeof body.totalPeople === "number" && Number.isFinite(body.totalPeople) && body.totalPeople >= 0 ? Math.trunc(body.totalPeople) : undefined;
    return {
      contacts,
      ...(nextPageToken && { nextPageToken }),
      ...(totalSize !== undefined && { totalSize }),
      provenance: "contacts",
    };
  }

  /** One contact by its resource name, with its note bounded to `maxNotesChars`. */
  async readContact(resourceName: string, options: { maxNotesChars?: number; signal?: AbortSignal } = {}): Promise<ContactDetail> {
    this.assertConnected();
    if (typeof resourceName !== "string" || !resourceOf(resourceName)) throw new TypeError("That is not a Google contact resource name.");
    const maxNotesChars = boundedChars(options.maxNotesChars, this.options.maxNotesChars ?? CONTACTS_LIMITS.defaultNotesChars, CONTACTS_LIMITS.mostNotesChars, "maxNotesChars");

    const { body } = await this.call(`/${resourceName}`, { personFields: DETAIL_FIELDS }, { ...(options.signal && { signal: options.signal }) });
    this.connected();
    const detail = detailOf(body, maxNotesChars);
    if (!detail) throw new ContactsError("Contacts answered with a contact Solum does not understand.", 200);
    return detail;
  }

  /** Contacts reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "contacts");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new ContactsError("Contacts reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "contacts"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, query: Record<string, string | string[] | undefined>, options: { signal?: AbortSignal; most?: number }): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.people.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) {
      for (const each of Array.isArray(value) ? value : [value]) if (each !== undefined) url.searchParams.append(name, each);
    }
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(options.signal && { signal: options.signal }), most: options.most ?? CONTACTS_LIMITS.answerBytes, within: CONTACTS_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Contacts' answer too; anything else means Contacts could not be reached.
      if (error instanceof ContactsError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "Contacts could not be reached.";
      this.markError(text);
      throw new ContactsError(text);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new ContactsError("Contacts answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): ContactsError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new ContactsError("Contacts asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Contacts reading was not granted or was revoked at Google.", "contacts"); } catch { /* Already marked. */ }
      return new ContactsError("Contacts reading was not granted. Connect Contacts again under Connections.", status, undefined, true);
    }
    const text = `Contacts answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a contact is not there; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new ContactsError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "contacts"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
