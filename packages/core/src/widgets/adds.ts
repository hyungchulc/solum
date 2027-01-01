import type { WidgetPart, WidgetQuery, WidgetSpec, WidgetWhen } from "../types.js";
import { isList } from "./description.js";

/** What a changed widget shows or does that it did not before. */
export type WidgetAddition = "records" | "lines" | "part" | "check" | "note" | "ask" | "usage";

const within = <T>(now: readonly T[] | undefined, before: readonly T[] | undefined) => !before || !!now?.every((item) => before.includes(item));
const wordsOf = (words = "") => words.toLowerCase().split(/\s+/).filter(Boolean);
/** Whether every record of the second span is one of the first, on each day. When that is not certain, it is said to be more. */
function spanWithin(now: WidgetWhen | undefined, before: WidgetWhen | undefined): boolean {
  if (!before) return true;
  if (!now || now.by !== before.by) return false;
  if (now.in === before.in) return (now.days ?? 0) <= (before.days ?? 0);
  return now.in === "today" && before.in !== "overdue" && before.in !== "tomorrow" || now.in === "tomorrow" && before.in === "next_days" && before.days! > 1;
}
/** A list of open things that gets a status of its own can show other ones than before. */
const queryWithin = (now: WidgetQuery = {}, before: WidgetQuery = {}) => within(now.types, before.types) && (before.statuses ? within(now.statuses, before.statuses) : !now.statuses)
  && within(now.priorities, before.priorities) && within(now.tags, before.tags) && wordsOf(before.words).every((word) => wordsOf(now.words).includes(word)) && spanWithin(now.when, before.when);
const checks = ({ parts }: WidgetSpec) => parts.some(({ kind, buttons }) => kind === "check_list" || buttons?.some((button) => button.do === "check_off"));
const asks = ({ parts }: WidgetSpec) => parts.flatMap(({ buttons = [] }) => buttons.flatMap((button) => button.do === "ask_home" ? button.question : []));
const notes = ({ parts }: WidgetSpec) => parts.some(({ buttons }) => buttons?.some((button) => button.do === "write_note"));

/**
 * In what a changed description goes beyond the one before. Whoever has said yes to a widget has said yes to that one, so what is here is
 * shown before the change counts. Fewer lines, another name, size, order or color are not here.
 */
export function widgetAdds(before: WidgetSpec, now: WidgetSpec): WidgetAddition[] {
  const adds = new Set<WidgetAddition>(), asked = (one: WidgetPart) => !!one.query;
  for (const part of now.parts) {
    const alike = before.parts.filter(({ kind }) => kind === part.kind || isList(part) && isList({ kind }));
    if (!alike.length && part.kind !== "buttons") adds.add("part");
    if (part.kind === "usage" && !alike.some((one) => one.period === part.period && one.groupBy === part.groupBy)) adds.add("usage");
    if (!asked(part)) continue;
    // What another part has shown as a list already is nothing new as a number.
    const known = before.parts.filter(asked).filter((one) => queryWithin(part.query, one.query));
    if (!known.length) adds.add("records");
    else if (isList(part) && !known.some((one) => isList(one) && one.query!.limit! >= part.query!.limit!) && alike.length) adds.add("lines");
  }
  if (checks(now) && !checks(before)) adds.add("check");
  if (notes(now) && !notes(before)) adds.add("note");
  if (asks(now).some((question) => !asks(before).includes(question))) adds.add("ask");
  return [...adds];
}
