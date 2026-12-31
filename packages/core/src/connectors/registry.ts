/**
 * The connector catalog (#521, docs/research/connector-catalog.md) in code: the short curated Tier 1 list, the states
 * a connection goes through, and the scopes of each Google Workspace service.
 *
 * This file is data and rules only. It says what Solum knows about a connector, which capability of a service this
 * build can use (`read`, `write` or `send`) and what a cloud agent may share. Nothing here reaches a provider; the
 * Google account is in `google.ts`, the Gmail read path in `gmail.ts`, the Contacts read path in `contacts.ts`,
 * the Google Calendar read path in `calendar.ts` (separate from the ICS/CalDAV calendar module of #143 in `src/calendar/`),
 * the Google Drive read path in `drive.ts`, the Google Docs read path in `docs.ts`, the Google Sheets read path in
 * `sheets.ts`, the Google Slides read path in `slides.ts`, the Google Tasks read path in `tasks.ts`, the Google
 * Forms read path in `forms.ts` and the Google Meet read path in `meet.ts`.
 *
 * Scope strings are the providers' own (Google's authorization scopes, read 2026-12-29/30). A capability that is not
 * in `available` has its scopes listed for the consent text and the catalog, but it is refused: no screen may show a
 * capability as connected before a slice implements and tests it.
 */

export const CONNECTOR_STATES = ["discovered", "configured", "authenticated", "connected", "error", "needs_reauth", "revoked"] as const;
export type ConnectorState = typeof CONNECTOR_STATES[number];

export const CONNECTOR_CAPABILITIES = ["read", "write", "send"] as const;
export type ConnectorCapability = typeof CONNECTOR_CAPABILITIES[number];

export type ConnectorOs = "cross" | "macos";
/** How a cloud agent may use the connection. `broker`: only through Solum, under the broker model. */
export type ConnectorShare = "broker" | "local_only" | "none";
/** What the provider asks when an app of the public uses the scope. */
export type ScopeSensitivity = "restricted" | "sensitive" | "non-sensitive";
/** `available`: at least one capability of the connector is built and tested in this build. */
export type ConnectorStatus = "available" | "planned";

export interface ConnectorScope {
  /** The provider's own scope string. */
  scope: string;
  /** What it lets Solum do, in one line for the consent text. */
  purpose: string;
  sensitivity: ScopeSensitivity;
  /** Asked only when the user turns the advanced choice on, never by default. */
  advanced?: boolean;
}

export interface ConnectorService {
  id: string;
  name: string;
  /** Capabilities this build can use now. A capability with listed scopes that is not here is refused. */
  available: readonly ConnectorCapability[];
  /** Capabilities that only Solum itself uses, for what the user has switched on in its own screens. They have a consent of their own, and no agent is ever offered one. */
  own?: readonly ConnectorCapability[];
  scopes: Partial<Record<ConnectorCapability, readonly ConnectorScope[]>>;
  /** Something the screen or the catalog should say about this service. */
  note?: string;
}

export interface ConnectorDefinition {
  id: string;
  name: string;
  os: ConnectorOs;
  status: ConnectorStatus;
  /** How the user authorizes it, in a few words. */
  auth: string;
  /** How a cloud agent may use it under the broker model. */
  share: ConnectorShare;
  /** Asked with every consent to know which account it is. All of them are non-sensitive. */
  identityScopes?: readonly ConnectorScope[];
  services: readonly ConnectorService[];
  note?: string;
}

/** Something of a connector did not happen, or cannot be done here. The message is plain English for now. */
export class ConnectorError extends Error {}

/** A change of state that the state machine does not allow, such as `discovered` straight to `connected`. */
export class ConnectorStateError extends ConnectorError {}

/**
 * Where a state may go next. A state may always be written again while it stays the same (a second successful read,
 * a new error text). The table is the "states, never a fake badge" rule: a connection cannot be shown as
 * `connected` before a token exchange made it `authenticated`, and a token that Google ended moves to `needs_reauth`.
 */
const NEXT: Record<ConnectorState, readonly ConnectorState[]> = {
  discovered: ["configured", "revoked"],
  configured: ["authenticated", "error", "needs_reauth", "revoked"],
  authenticated: ["connected", "error", "needs_reauth", "revoked"],
  connected: ["authenticated", "error", "needs_reauth", "revoked"],
  error: ["configured", "authenticated", "connected", "needs_reauth", "revoked"],
  needs_reauth: ["configured", "authenticated", "revoked"],
  revoked: ["configured", "authenticated"],
};

export function canTransition(from: ConnectorState, to: ConnectorState): boolean {
  return from === to || NEXT[from].includes(to);
}

export function assertTransition(from: ConnectorState, to: ConnectorState, what = "connector"): void {
  if (!canTransition(from, to)) throw new ConnectorStateError(`A ${what} cannot go from ${from} to ${to}.`);
}

/** Google's API scopes all sit under there; the Gmail scopes in `docs/research/connector-catalog.md` were read from Google's scope tables. */
const google = (name: string) => `https://www.googleapis.com/auth/${name}`;
const gscope = (name: string, purpose: string, sensitivity: ScopeSensitivity, advanced = false): ConnectorScope =>
  ({ scope: google(name), purpose, sensitivity, ...(advanced && { advanced: true }) });

/**
 * One Google account, then a row per service and per capability. Gmail read (`gmail.readonly`), Contacts read
 * (`contacts.readonly`), Google Calendar read (`calendar.events.readonly` + `calendar.calendarlist.readonly`), Google
 * Drive read (`drive.file` only; `drive.readonly` and `drive.metadata.readonly` stay advanced and off), Google Docs
 * read (`documents.readonly` only), Google Sheets read (`spreadsheets.readonly` only), Google Slides read
 * (`presentations.readonly` only), Google Tasks read (`tasks.readonly` only), Google Forms read
 * (`forms.body.readonly` + `forms.responses.readonly` only) and Google Meet read (`meetings.space.readonly` only)
 * are the built read paths. Calendar two-way sync stays in #143 and Tasks two-way
 * sync in #144, using this same Google account. The broad Gmail scope `https://mail.google.com/` (permanent delete)
 * is never listed and never asked for.
 */
const GOOGLE_SERVICES: readonly ConnectorService[] = [
  {
    id: "gmail", name: "Gmail", available: ["read"],
    scopes: {
      read: [gscope("gmail.readonly", "Search your mail and read messages and threads.", "restricted")],
      write: [gscope("gmail.compose", "Create drafts for you to review before sending.", "restricted")],
      send: [gscope("gmail.send", "Send mail as you, only after you approve each message.", "sensitive")],
    },
    note: "Reading is built. Drafts and sending are not yet.",
  },
  {
    id: "calendar", name: "Google Calendar", available: ["read"], own: ["write"],
    scopes: {
      read: [
        gscope("calendar.events.readonly", "Read the events of your calendars.", "sensitive"),
        gscope("calendar.calendarlist.readonly", "See which calendars you have.", "sensitive"),
      ],
      write: [gscope("calendar.events", "Add and change events in your calendars.", "sensitive")],
    },
    note: "Reading your calendars and their events with calendar.events.readonly and calendar.calendarlist.readonly is built for agents. Adding and changing events with calendar.events is only for Solum's own sync (#143), with a consent of its own.",
  },
  {
    id: "drive", name: "Google Drive", available: ["read"],
    scopes: {
      read: [
        gscope("drive.file", "Files you open with Solum's picker, or that Solum creates.", "non-sensitive"),
        gscope("drive.readonly", "Search your whole Drive. Advanced: off unless you turn it on.", "restricted", true),
        gscope("drive.metadata.readonly", "See the names and details of files in your whole Drive. Advanced: off unless you turn it on.", "restricted", true),
      ],
      write: [gscope("drive.file", "Files you open with Solum's picker, or that Solum creates.", "non-sensitive")],
    },
    note: "Reading with drive.file only is built: the files that you choose in Google's picker, for each account; drive.readonly and drive.metadata.readonly stay advanced and off, and writing, deleting and sharing are not yet.",
  },
  {
    id: "docs", name: "Google Docs", available: ["read"],
    scopes: {
      read: [gscope("documents.readonly", "Read your documents.", "sensitive")],
      write: [gscope("documents", "Change your documents.", "sensitive")],
    },
    note: "Reading a document's text and heading outline by its id with documents.readonly is built; the list and search come from Drive, and writing (documents) is listed and refused.",
  },
  {
    id: "sheets", name: "Google Sheets", available: ["read"],
    scopes: {
      read: [gscope("spreadsheets.readonly", "Read your spreadsheets.", "sensitive")],
      write: [gscope("spreadsheets", "Change your spreadsheets.", "sensitive")],
    },
    note: "Reading a spreadsheet's metadata and a bounded cell range with spreadsheets.readonly is built; the write scope spreadsheets is listed and refused, and one scope covers a whole spreadsheet, not one tab.",
  },
  {
    id: "slides", name: "Google Slides", available: ["read"],
    scopes: {
      read: [gscope("presentations.readonly", "Read your presentations.", "sensitive")],
      write: [gscope("presentations", "Change your presentations.", "sensitive")],
    },
    note: "Reading a presentation's title, slides and speaker notes by its id with presentations.readonly is built; the list and search come from Drive, and writing (presentations) is listed and refused.",
  },
  {
    id: "tasks", name: "Google Tasks", available: ["read"], own: ["write"],
    scopes: {
      read: [gscope("tasks.readonly", "Read your tasks and task lists.", "sensitive")],
      write: [gscope("tasks", "Add and change your tasks.", "sensitive")],
    },
    note: "Reading your task lists and tasks with tasks.readonly is built for agents. Adding and changing tasks with the scope tasks is only for Solum's own sync (#144), with a consent of its own.",
  },
  {
    id: "contacts", name: "Google Contacts", available: ["read"],
    scopes: {
      read: [
        gscope("contacts.readonly", "Read the contacts you have saved.", "sensitive"),
        gscope("contacts.other.readonly", "Read the people you have written to, called \"other contacts\". Advanced: off unless you turn it on.", "sensitive", true),
        gscope("directory.readonly", "Read the directory of a Workspace organization you belong to. Advanced: off unless you turn it on.", "sensitive", true),
      ],
      write: [gscope("contacts", "Add and change your contacts.", "sensitive")],
    },
    note: "Reading your saved contacts with contacts.readonly is built; other contacts, the Workspace directory and every write are not yet. For telling people apart when addressing mail, never a bulk export to a model.",
  },
  {
    id: "chat", name: "Google Chat", available: [],
    scopes: {
      read: [
        gscope("chat.messages.readonly", "Read messages in your Chat spaces.", "sensitive"),
        gscope("chat.spaces.readonly", "See which Chat spaces you are in.", "sensitive"),
        gscope("chat.memberships.readonly", "See who is in your Chat spaces.", "sensitive"),
      ],
      write: [gscope("chat.messages.create", "Write messages in your Chat spaces.", "sensitive")],
    },
    note: "Needs a Google Chat app configured in the Cloud project. Comes after the eight services above.",
  },
  {
    id: "meet", name: "Google Meet", available: ["read"],
    scopes: {
      read: [gscope("meetings.space.readonly", "Read the details of your meeting spaces and their conferences.", "sensitive")],
      write: [
        gscope("meetings.space.created", "Create and change the meeting spaces your app created, and end their conferences.", "sensitive"),
        gscope("meetings.space.settings", "Change the settings for your Google Meet calls.", "non-sensitive"),
        gscope("drive.meet.readonly", "Read the recordings and transcripts Google Meet saved in your Drive.", "restricted"),
      ],
    },
    note: "Reading a meeting space's details and a bounded page of conference records with meetings.space.readonly is built; recordings and transcripts sit in Drive, and creating or changing spaces (meetings.space.created), changing settings (meetings.space.settings) and reading Meet files in Drive (drive.meet.readonly) are listed and refused.",
  },
  {
    id: "forms", name: "Google Forms", available: ["read"],
    scopes: {
      read: [
        gscope("forms.body.readonly", "Read the questions of your forms.", "sensitive"),
        gscope("forms.responses.readonly", "Read the answers to your forms.", "sensitive"),
      ],
      write: [gscope("forms.body", "Change your forms.", "sensitive")],
    },
    note: "Reading a form's questions by its id with forms.body.readonly and a bounded page of its responses with forms.responses.readonly is built; the list and search come from Drive, and writing (forms.body) is listed and refused.",
  },
];

const GOOGLE: ConnectorDefinition = {
  id: "google",
  name: "Google Workspace",
  os: "cross",
  status: "available",
  auth: "OAuth 2.0 authorization code with PKCE, loopback redirect on 127.0.0.1, your own Google OAuth client",
  share: "broker",
  identityScopes: [
    { scope: "openid", purpose: "Know which Google account is connected.", sensitivity: "non-sensitive" },
    { scope: "email", purpose: "Show the address of the connected Google account.", sensitivity: "non-sensitive" },
  ],
  services: GOOGLE_SERVICES,
  note: "Google Keep has no consumer API and is not here. One account connection, then a row per service and capability.",
};

/**
 * The curated Tier 1 list. Only Google has code in this build; the rest is the catalog the screen and the consent
 * text will show, with what waits for what. Apple connectors count as connected only after a hands-on signed-in test
 * on the owner's Mac (#143, #144, #489–#491), and they are local only.
 */
export const CONNECTOR_CATALOG: readonly ConnectorDefinition[] = [
  GOOGLE,
  { id: "slack", name: "Slack", os: "cross", status: "planned", auth: "Your own Slack app (Socket Mode) for DMs; OAuth user token for channels and search", share: "broker", services: [], note: "Direct messages work through your own Slack app. Reading channels and search are not built." },
  { id: "notion", name: "Notion", os: "cross", status: "planned", auth: "OAuth integration with read, insert and update content choices", share: "broker", services: [], note: "Export import exists (#277). A live connection is not built." },
  { id: "github", name: "GitHub", os: "cross", status: "planned", auth: "OAuth app or fine-grained GitHub App; the user's GitHub connection is separate", share: "broker", services: [], note: "Not built as a connector." },
  { id: "linear", name: "Linear", os: "cross", status: "planned", auth: "OAuth 2.1 with PKCE; API key with read-only permission as fallback", share: "broker", services: [] },
  { id: "figma", name: "Figma", os: "cross", status: "planned", auth: "OAuth; Figma's catalog of MCP clients has a waitlist", share: "broker", services: [] },
  { id: "discord", name: "Discord", os: "cross", status: "planned", auth: "Bot token or OAuth2 user token; no official MCP server counted", share: "broker", services: [] },
  { id: "microsoft365", name: "Microsoft 365", os: "cross", status: "planned", auth: "Microsoft Graph, OAuth 2.0 through Entra ID", share: "broker", services: [], note: "Outlook Calendar and To Do are named in #143 and #144. The family connection is not built." },
  { id: "apple-calendar", name: "Apple Calendar", os: "macos", status: "planned", auth: "EventKit permission on this Mac", share: "broker", services: [], note: "#143. Connected only after a signed-in test on the owner's Mac." },
  { id: "apple-reminders", name: "Apple Reminders", os: "macos", status: "planned", auth: "EventKit reminders permission on this Mac", share: "broker", services: [], note: "#144. Connected only after a signed-in test on the owner's Mac." },
  { id: "apple-contacts", name: "Apple Contacts", os: "macos", status: "planned", auth: "Automation permission for Contacts.app, and the Contacts permission, on this Mac", share: "broker", services: [], note: "#490. The user can look people up under Connections (appleContacts.ts), and Home can when the user lets it (homeLooks.ts). Nothing of it is a service that an agent can use." },
  { id: "apple-location", name: "Location", os: "macos", status: "planned", auth: "Core Location, one-shot foreground only", share: "local_only", services: [], note: "#490. No background tracking and no stored history." },
  { id: "apple-mail", name: "Apple Mail", os: "macos", status: "planned", auth: "Automation permission for Mail.app on this Mac", share: "broker", services: [], note: "#489. The user can search chosen mailboxes and open a draft or a reply in Mail under Connections (appleMail.ts), and Home can search when the user lets it (homeLooks.ts). Nothing of it is a service that an agent can use." },
  { id: "apple-messages", name: "Apple Messages", os: "macos", status: "planned", auth: "No supported API for Messages history", share: "local_only", services: [], note: "#489. macOS has a scripting way to write with Messages, and none to read. BlueBubbles (iMessage) stays the only route, separate from this tile." },
  { id: "apple-notes", name: "Apple Notes", os: "macos", status: "planned", auth: "Automation permission for Notes.app on this Mac", share: "broker", services: [], note: "#491. The user can read and copy chosen folders under Connections (appleNotes.ts), and Home can read them when the user lets it (homeLooks.ts). Nothing of it is a service that an agent can use." },
];

export const connectorDefinition = (id: string): ConnectorDefinition | undefined => CONNECTOR_CATALOG.find((connector) => connector.id === id);

export const connectorService = (connectorId: string, serviceId: string): ConnectorService | undefined =>
  connectorDefinition(connectorId)?.services.find((service) => service.id === serviceId);

/** Whether this build can use that capability of that service now. Everything else is refused. */
export const isCapabilityAvailable = (connectorId: string, serviceId: string, capability: ConnectorCapability): boolean =>
  connectorService(connectorId, serviceId)?.available.includes(capability) ?? false;

/** The same for Solum itself, which can write where the user has let it, see `own`. Never asked for an agent. */
export const isCapabilityUsable = (connectorId: string, serviceId: string, capability: ConnectorCapability): boolean =>
  isCapabilityAvailable(connectorId, serviceId, capability) || (connectorService(connectorId, serviceId)?.own?.includes(capability) ?? false);

/** The scopes to ask for one service and capability. Advanced scopes are left out unless the user turned them on. */
export function scopesFor(connectorId: string, serviceId: string, capability: ConnectorCapability, options: { advanced?: boolean } = {}): ConnectorScope[] {
  const scopes = connectorService(connectorId, serviceId)?.scopes[capability] ?? [];
  return scopes.filter((entry) => options.advanced || !entry.advanced);
}

export const scopeStringsFor = (connectorId: string, serviceId: string, capability: ConnectorCapability, options: { advanced?: boolean } = {}): string[] =>
  scopesFor(connectorId, serviceId, capability, options).map((entry) => entry.scope);

/** Every scope a service lists, for any capability. What a service row counts as its own granted scopes. */
export function serviceScopeStrings(connectorId: string, serviceId: string): string[] {
  const scopes = connectorService(connectorId, serviceId)?.scopes ?? {};
  return [...new Set(Object.values(scopes).flatMap((list) => (list ?? []).map((entry) => entry.scope)))];
}
