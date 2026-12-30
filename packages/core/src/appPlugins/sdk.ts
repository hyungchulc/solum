/**
 * The contract between Solum and an app plugin, version 3. This file imports nothing, so an author can copy it.
 * The guide is docs/plugins.md. A plugin for the memory of Solum is something else: see docs/memory-plugins.md.
 */

/**
 * Goes up when the contract gets something new, so that an older Solum can say that it is too old. A plugin names the lowest version
 * that has what it uses, and one for an older version goes on working. Version 2 added the jobs, and version 3 the key of a record.
 */
export const PLUGIN_API_VERSION = 3;

/** What a plugin has to ask for. Its own storage, the commands and the panels need no permission. */
export const PLUGIN_PERMISSIONS = ["records.search", "records.create", "jobs.run"] as const;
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
 * What Solum does for a plugin, and only while it works on something that Solum has asked it for: a command, a panel or a job. Each of
 * these fails with an error whose `code` is "not_allowed", "too_much" or "invalid".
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

export type PluginRefusal = "not_allowed" | "too_much" | "invalid";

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
  /** What the user has looked at waits this long for the yes. */
  lookMs: 30 * 60_000,
  storageKeys: 100, storageKeyLength: 100, storageBytes: 256 * 1024,
} as const;
