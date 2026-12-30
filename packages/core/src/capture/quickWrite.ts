// The desktop app imports this file too, so nothing here may need Node at run time.
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import type { SentPlace } from "../models/sentLog.js";
import type { SolumSettings } from "../types.js";

/** Of one request, in characters. The Mac app stops reading at the same numbers. */
export const QUICK_WRITE_LIMITS = { request: 4000, selection: 12_000, draft: 2000, window: 6000, result: 40_000 };
/** The last ones that are kept in the list. */
export const QUICK_WRITE_KEPT = 50;

/** The app that was in front when the shortcut was pressed. */
export interface QuickWriteApp { id: string; name: string }

export interface QuickWriteAsk {
  /** What the user said or typed. Empty for a plain press, and then what is in front of them decides. */
  request: string;
  selection: string;
  /** The selection is in a field that can be written in, so the result takes its place. */
  editable: boolean;
  /** What is in the field already, without a selection. */
  draft?: string;
  /** What is to be read in the window in front. */
  window?: string;
  app: QuickWriteApp;
}

/** What a request without words of the user means: `selection` to improve, `answer` to reply to what is selected, `reply` to the open conversation. */
export type QuickWriteWhat = "request" | "selection" | "answer" | "reply";
export function whatToWrite({ request, selection, editable, window }: Pick<QuickWriteAsk, "request" | "selection" | "editable" | "window">): QuickWriteWhat | undefined {
  if (request.trim()) return "request";
  if (selection.trim()) return editable ? "selection" : "answer";
  return window?.trim() ? "reply" : undefined;
}

/** What the model got besides the request, for the user to see before anything is inserted. */
export interface QuickWriteUsed {
  selection: number;
  draft: number;
  /** As it was sent, so without the lines that were left out. */
  window: string;
  memory: { title: string; path: string }[];
  /** Lines and memories that no model got, because of the words that the user has excluded. */
  leftOut: number;
}
export interface QuickWritten { text: string; modelUsed: string; place: SentPlace; used: QuickWriteUsed }

export type QuickWriteKind = "dictate" | "write";
/** One that was inserted or copied. Neither the selection nor the window is in it. */
export interface QuickWriteEntry { id: string; at: string; kind: QuickWriteKind; app: string; request: string; result: string }

/** What the small window of Quick write needs to know at every press. */
export interface QuickWriteState {
  workspaceKey: string;
  general: SolumSettings["general"];
  appearance: SolumSettings["appearance"];
  excludeApps: string[];
  privateMode: boolean;
  /** This Mac can write down speech by itself. */
  speaksHere: boolean;
  incognito: boolean;
}

/** The same list that keeps an app out of captures: Solum neither reads there nor writes. */
export const leftAlone = ({ id, name }: QuickWriteApp, { excludeApps }: Pick<SolumSettings["privacy"], "excludeApps">) =>
  !evaluateIngestFilter({ kind: "capture", title: "", body: "", appName: name, bundleId: id }, { excludeApps, excludeNotifications: { apps: [], keywords: [] } }).allowed;

/** Plain text and nothing that a terminal or an editor would take for a key. */
export const plainText = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, "").trim();
/** The result in the place of what was selected, with the spaces and the line end that were selected along with the words. */
export const inPlaceOf = (selection: string, text: string) => selection.trim() ? /^\s*/.exec(selection)![0] + text + /\s*$/.exec(selection)![0] : text;
/** What fits into one look at the place where it lands. */
export const isShortText = (text: string) => text.length <= 280 && !text.includes("\n");
