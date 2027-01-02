import { getSettings, hasExcludedWords, LOCAL_MODEL, needsNoAccount, placeOf, privateMode, type AskedInChat, type OneDb } from "@solum/core";
import type { SourceFilter } from "./homeSources.js";

/** Written longer ago than this, the model has to know when. */
const LONG_AGO_MS = 5 * 60_000;
const MOST_TIMES = 20;

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const moment = (at: number) => new Date(at).toLocaleString("en-GB", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
function offset(at: number) {
  const minutes = -new Date(at).getTimezoneOffset(), part = (value: number) => String(Math.floor(Math.abs(value))).padStart(2, "0");
  return `UTC${minutes < 0 ? "-" : "+"}${part(minutes / 60)}:${part(minutes % 60)}`;
}
const ago = (ms: number) => ms < 90 * 60_000 ? `${Math.round(ms / 60_000)} minutes ago` : `${Math.round(ms / 3_600_000)} hours ago`;

/** What the model has to know of a message from a messenger: the present, when it was written, and what a chat there can and cannot do. */
export function messengerSituation({ lines, now, records }: Pick<AskedInChat, "lines" | "now" | "records">): string {
  const old = lines.filter(({ sentAt }) => now - sentAt > LONG_AGO_MS);
  // A message can have more than one line of its own, and the model counts those that it sees.
  let last = 0;
  const places = lines.map(({ text }) => { const first = last + 1; last += text.split("\n").length; return first === last ? `line ${first}` : `lines ${first} to ${last}`; });
  const times = !old.length ? [] : lines.length === 1 || lines.at(-1)!.sentAt - lines[0]!.sentAt <= LONG_AGO_MS
    ? [`The message was not written now, but on ${moment(lines.at(-1)!.sentAt)}, ${ago(now - lines.at(-1)!.sentAt)}. Words such as “today” or “tonight” in it are about that day, and it may be too late for what it asks.`]
    : ["The lines of the message were written at different times. Words such as “today” in a line are about the day of that line:",
      ...lines.map(({ sentAt }, i) => ({ sentAt, place: places[i]! })).slice(-MOST_TIMES).map(({ sentAt, place }) => `- ${place}: ${moment(sentAt)}, ${ago(Math.max(0, now - sentAt))}`)];
  return [
    `This message comes from a messenger, from a chat that the user has confirmed as their own. It is now ${moment(now)}, ${zone()}, ${offset(now)}.`,
    ...times,
    ...(lines.length > 1 ? ["Its lines were sent one after the other and are one message. Give one answer to all of it. A later line corrects an earlier one."] : []),
    "Write a short, plain message as one does in a chat: no headings, no tables, no other Markdown, and no source labels such as [R1] or [M1].",
    "From here you can only read and answer. You can make, change or send nothing: no dashboard, task, event, note, repeating job or setting. When the user really asks for that, say that it can be done in the Solum app, a dashboard on Home there. A message that only mentions such a thing is a question like any other.",
    ...(records ? [] : ["You do not see the tasks, events and notes of the user here. When the message asks about them, say so, and that they can be switched on for this chat under Connections in Solum. Do not guess."]),
  ].join("\n");
}

/** For a chat that is only in memory while Solum is incognito. */
export const INCOGNITO_SITUATION = "This chat is incognito, and Solum saves nothing of it. So you can make no dashboard, widget, task or note here. When the user really asks for a dashboard or a widget, say that Solum keeps them in its database and makes none in incognito, and that Home makes one after that. A message that only mentions a dashboard is a question like any other.";

/** While the user keeps Home on this computer, or lets only models here answer, what is in One DB does not go into a messenger either. */
export const recordsMayLeave = (db: OneDb): boolean => !getSettings(db).privacy.homeLocalOnly && !privateMode(db).localOnly;

/**
 * Nothing with a word that the user excludes, also when it was saved before they did. On Home that counts for what is on the screen and
 * said in meetings. Here it counts for notes and memory pages too, because the answer goes on to somebody else's service.
 */
export const mayGoToMessenger = (db: OneDb): SourceFilter => (title, text) => !hasExcludedWords(db, [title, text]);

/** Whether a line is of another day than this one, so that “today” in it means that day. */
export const fromEarlierDay = ({ lines, now }: Pick<AskedInChat, "lines" | "now">): boolean => lines.some(({ sentAt }) => new Date(sentAt).toDateString() !== new Date(now).toDateString());

/** Whether only a model on this computer gets what this one is asked. Nobody knows that of a choice by Solum before it is made. */
export const answersHere = async (db: OneDb, modelId: string): Promise<boolean> =>
  modelId === LOCAL_MODEL || privateMode(db).localOnly || needsNoAccount(modelId) && (await placeOf(modelId)).at === "here";

/** Labels mean something only where their sources are shown. */
export const withoutLabels = (text: string) => text.replace(/[ \t]*\[(?:[RM]\d+|\?)\]/g, "");
