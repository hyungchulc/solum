/**
 * The contract between Solum and an app plugin, version 4. This file imports nothing, so an author can copy it.
 * The guide is docs/plugins.md. A plugin for the memory of Solum is something else: see docs/memory-plugins.md.
 */

/**
 * Goes up when the contract gets something new, so that an older Solum can say that it is too old. A plugin names the lowest version
 * that has what it uses, and one for an older version goes on working. Version 2 added the jobs, version 3 the key of a
 * record, and version 4 the importers, exporters and connectors.
 */
export const PLUGIN_API_VERSION = 4;

/** What a plugin has to ask for. Its own storage, the commands and the panels need no permission. */
export const PLUGIN_PERMISSIONS = ["records.search", "records.create", "jobs.run", "files.import", "records.export", "connectors.search"] as const;
export type PluginPermission = typeof PLUGIN_PERMISSIONS[number];

export interface PluginContribution {
  /** Lowercase letters, digits and hyphens. */
  id: string;
  title: string;
}

/** Something that Solum starts by itself. Needs version 2 and the permission "jobs.run". */
export interface PluginJob extends PluginContribution {
  every: "hour" | "day";
  /** For "day", and only for that: when, such as "07:30", in the time zone of the scheduler. */
  at?: string;
}

/** Makes records from a file that the user picks. Needs version 4 and the permission "files.import". */
export interface PluginImporter extends PluginContribution {
  /** The endings of the files that it reads, such as [".csv"]. */
  files: string[];
}

/** Makes one file from records that the user chooses. Needs version 4 and the permission "records.export". */
export interface PluginExporter extends PluginContribution {
  /** The ending of the file, such as ".csv". Solum puts it behind the name. */
  file: string;
}

/** A place that the user can search and read in, and not change. Needs version 4 and the permission "connectors.search". */
export interface PluginConnector extends PluginContribution {
  /** The names of the servers that Solum fetches from for it, such as ["api.example.org"]. A subdomain is another name. */
  hosts: string[];
}

/** The content of solum-plugin.json in the folder of the plugin. A field that is not listed here is refused. */
export interface PluginManifest {
  apiVersion: number;
  /** Lowercase letters, digits and hyphens. */
  id: string;
  name: string;
  version: string;
  description?: string;
  /** The JavaScript module (.mjs or .js) to load, relative to the folder. */
  entry: string;
  permissions?: PluginPermission[];
  contributes?: {
    /** In the command palette. */
    commands?: PluginContribution[];
    /** Shown in a window of Solum, drawn by Solum. */
    panels?: PluginContribution[];
    /** In the scheduler. */
    jobs?: PluginJob[];
    importers?: PluginImporter[];
    exporters?: PluginExporter[];
    connectors?: PluginConnector[];
  };
}

/** The default export of the entry. The ids are those of the manifest. */
export interface SolumPlugin {
  commands?: Record<string, (solum: SolumHost) => PluginOutcome | Promise<PluginOutcome>>;
  panels?: Record<string, {
    open(solum: SolumHost): PluginView | Promise<PluginView>;
    /** A button was pressed or a form was sent. The view that it returns takes the place of the one before. */
    action?(solum: SolumHost, event: PluginAction): PluginView | Promise<PluginView>;
  }>;
  jobs?: Record<string, (solum: SolumHost) => PluginJobResult | Promise<PluginJobResult>>;
  /** Writes nothing: Solum shows what comes back, and makes the records itself after a yes. */
  importers?: Record<string, (solum: SolumHost, file: PluginFile) => PluginImport | Promise<PluginImport>>;
  exporters?: Record<string, (solum: SolumHost, records: PluginExportRecord[]) => PluginExport | Promise<PluginExport>>;
  connectors?: Record<string, {
    search(solum: SolumHost, question: PluginQuestion): PluginFound | Promise<PluginFound>;
    /** The text of one that was found, by its id. */
    read(solum: SolumHost, id: string): PluginRead | Promise<PluginRead>;
  }>;
}

/** What the user has picked. Where it is on the computer is not told. */
export interface PluginFile {
  name: string;
  bytes: Uint8Array;
  /** The content as UTF-8. */
  text(): string;
}

export interface PluginImport {
  records: PluginImportRecord[];
  /** What is in the file and makes no record, and why, for the user. */
  leftOut?: { title: string; reason: string }[];
}

export interface PluginImportRecord {
  /** What this one is called in its source, and the same each time. By it, a second import knows it again. It is one name with the `key` of `records.create`. */
  id: string;
  type: "task" | "note";
  title: string;
  body?: string;
  tags?: string[];
  dueAt?: string;
  /** Only for a task. */
  done?: boolean;
}

/** A whole record, without its files and other details. */
export interface PluginExportRecord {
  id: string;
  type: PluginRecordType;
  title: string;
  body: string;
  tags: string[];
  status: "inbox" | "todo" | "in_progress" | "done" | "archived";
  priority: "low" | "medium" | "high";
  dueAt?: string;
  startAt?: string;
  endAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** The name without its ending, and the content as a text or in base64. */
export type PluginExport = { name: string; text: string } | { name: string; base64: string };

export interface PluginQuestion {
  /** Can be empty, for the newest. */
  query: string;
  /** Times in UTC, when only what is from then on, or from before then, is wanted. */
  since?: string;
  until?: string;
  /** More than these are not taken. */
  limit: number;
}

export interface PluginFound {
  items: PluginFoundItem[];
  more?: boolean;
}

export interface PluginFoundItem {
  id: string;
  title: string;
  /** Short facts, such as who has written it. */
  about?: string[];
  /** A time in UTC, or a day. */
  at?: string;
  /** Where the user can look at it. Only https, and only on one of the `hosts`. */
  link?: string;
  /** The first words, or the part that fits. */
  text?: string;
}

export interface PluginRead {
  text: string;
  more?: boolean;
}

/** What a command leaves the user with. */
export type PluginOutcome = { message: string } | { panel: string } | void;

/** What the history of the scheduler says about a run. Nobody waits for it, so it opens no panel. */
export type PluginJobResult = { message: string } | void;

export interface PluginAction {
  /** The id of the button or the form. */
  id: string;
  /** What is in the fields of the form, by name. Empty for a button. */
  values: Record<string, string | number | boolean>;
}

export interface PluginView {
  blocks: PluginBlock[];
}

/** Plain text everywhere: Solum shows it as it is, without HTML or Markdown. */
export type PluginBlock =
  | { type: "text"; text: string; style?: "normal" | "heading" | "muted" }
  | { type: "list"; items: { title: string; detail?: string }[] }
  | { type: "table"; columns: string[]; rows: (string | number)[][] }
  | { type: "form"; id: string; submit: string; fields: PluginField[] }
  | { type: "button"; id: string; label: string };

export interface PluginField {
  name: string;
  label: string;
  type: "text" | "multiline" | "number" | "date" | "checkbox" | "choice";
  value?: string | number | boolean;
  required?: boolean;
  /** For a choice. */
  options?: { value: string; label: string }[];
}

export type PluginRecordType = "task" | "note" | "event" | "project" | "artifact";
export type PluginJson = string | number | boolean | null | PluginJson[] | { [key: string]: PluginJson };

/**
 * What Solum does for a plugin, and only while it works on something that Solum has asked it for: a command, a panel, a job and so on.
 * Each of these fails with an error whose `code` is "not_allowed", "too_much" or "invalid", and `fetch` also with "unreachable".
 */
export interface SolumHost {
  /** The version that the manifest names. */
  apiVersion: number;
  /** An empty folder that the plugin may write to. It is gone when the plugin ends. */
  dataDir: string;
  records: {
    /** Needs "records.search". Best first. Captures of the screen are never among them. */
    search(query: string, options?: { type?: PluginRecordType; limit?: number }): Promise<PluginRecordHit[]>;
    /**
     * Needs "records.create". The record says which plugin has made it. With a `key`, which needs version 3, the plugin makes one record
     * for it and no more: when there is one with this key already, nothing is made or changed, and the answer has the id of that one.
     */
    create(record: { type: "task" | "note"; title: string; body?: string; tags?: string[]; dueAt?: string; key?: string }): Promise<PluginRecordMade>;
  };
  /** Small and lasting, for this plugin alone. */
  storage: {
    get(key: string): Promise<PluginJson | null>;
    set(key: string, value: PluginJson): Promise<void>;
    delete(key: string): Promise<void>;
    keys(): Promise<string[]>;
  };
  /**
   * Gets a page or an answer from one of the `hosts` of a connector, with https and GET, and only while that connector is asked. Solum
   * sends no name or password along and follows no redirect: `location` says where it leads. Needs version 4 and "connectors.search".
   */
  fetch(url: string, options?: { accept?: string }): Promise<PluginFetched>;
}

export interface PluginFetched {
  status: number;
  /** Such as "application/json". */
  type: string;
  text: string;
  location?: string;
}

export interface PluginRecordMade {
  id: string;
  /** Only when nothing was made, because there is a record with this key: where that one is. The user can bring one back from the trash. */
  existing?: "kept" | "trash";
}

export interface PluginRecordHit {
  id: string;
  type: PluginRecordType;
  title: string;
  /** The part of the text that fits best, and not all of it. */
  excerpt: string;
  /** When it happened, else when it was saved. */
  at: string;
}

export type PluginRefusal = "not_allowed" | "too_much" | "invalid" | "unreachable";

/**
 * What the Node that runs a plugin may not be able to keep it from. Without everything else that docs/plugins.md lists, no plugin runs.
 * The app says each of these before the yes, and only while it is so.
 */
export const PLUGIN_GAPS = ["network"] as const;
export type PluginGap = typeof PLUGIN_GAPS[number];

export const PLUGIN_LIMITS = {
  /** Of the folder of a plugin. */
  files: 500, bytes: 10 * 1024 * 1024,
  /** Of one message, in either direction. */
  messageBytes: 256 * 1024,
  /** Of everything that a plugin says within ten seconds. */
  messages: 200,
  /** For one command, panel, button or job, with everything that the plugin asks Solum for meanwhile. */
  answerMs: 15_000,
  /** Commands, panels, buttons and jobs at once. */
  calls: 4,
  /** A plugin that nobody uses ends. */
  idleMs: 60_000,
  heapMb: 128,
  /** Records for one command, panel, button or job. */
  created: 20,
  /** Of a record, in characters. */
  recordKey: 200,
  /** Of the file that an importer gets or an exporter gives, and of what an importer gives or an exporter gets as a message. */
  fileBytes: 5 * 1024 * 1024, fileMessageBytes: 8 * 1024 * 1024,
  imported: 1000, exported: 2000,
  /** Of a connector: what one search gives, and what it can fetch for one question. */
  found: 20, readLength: 50_000, fetches: 5, fetchBytes: 1024 * 1024,
  /** What the user has looked at waits this long for the yes. */
  lookMs: 30 * 60_000,
  storageKeys: 100, storageKeyLength: 100, storageBytes: 256 * 1024,
} as const;
