import {
  ChangeReceipts, checkedWidget, IncognitoError, isIncognito, MadeWidgets, matchWidget, readStoredDashboardLayout, StaleWidgetError, textOf, told, WidgetAddsError, widgetAdds, widgetValues, withText,
  type MadeWidget, type OneDb, type WidgetValues,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import { optBoolean, optDate, optString, reqString, type Input } from "./validate.js";

/**
 * The widgets of the user's own (#768, #770): what they show now, a look at one before it is saved, and their adding, changing and removing.
 * `GET /api/widgets` and `POST /api/widgets/look` only read. A model never comes here: it can only propose a description in the chat, see
 * homeWidgets.ts, and what it wrote is saved by the yes of the user in the app.
 */
interface WidgetCall { ctx: SolumContext; params: string[]; query: Input; body: Input }
type Shown = MadeWidget & { /** Missing for one that is hidden, because nobody looks at it. */ values?: WidgetValues };

const shown = (db: OneDb, made: MadeWidget): Shown => ({ ...made, values: widgetValues(db, made.widget) });

export function listWidgets({ ctx: { db }, query }: WidgetCall): { widgets: Shown[] } {
  const hidden = optString(query, "hidden")?.split(",") ?? [];
  return { widgets: new MadeWidgets(db).list().map((made) => hidden.includes(made.id) ? made : shown(db, made)) };
}

/** With `before`, also in what it goes beyond that one. */
export function lookAtWidget({ ctx: { db }, body }: WidgetCall) {
  const widget = checkedWidget(body.widget), about = optString(body, "about");
  const match = about && matchWidget(widget, new MadeWidgets(db).list(), readStoredDashboardLayout(db).layout, about);
  const before = body.before === undefined ? match && match.saved?.widget : checkedWidget(body.before);
  return { widget, values: widgetValues(db, widget), ...(match && { match }), ...(before && { adds: widgetAdds(before, widget) }) };
}

/** `chat` says that it comes from a message. In incognito, nothing of one is kept. */
function writing<T>(db: OneDb, body: Input, write: (made: MadeWidgets) => T): T {
  try {
    return db.transaction(() => {
      if (optBoolean(body, "chat") && isIncognito(db)) throw told(IncognitoError, "Solum keeps a widget in One DB, so it adds none from a chat in incognito.");
      return write(new MadeWidgets(db));
    });
  } catch (error) {
    if (!(error instanceof StaleWidgetError || error instanceof WidgetAddsError)) throw error;
    const text = textOf(error), refused = new HttpError(409, error.message, error instanceof WidgetAddsError ? { adds: error.adds } : undefined);
    throw text ? withText(refused, text) : refused;
  }
}

export const addWidget = ({ ctx: { db }, body }: WidgetCall): Shown =>
  shown(db, writing(db, body, (made) => {
    // Two proposals with different ids can both have been previewed before either was saved.
    if (optBoolean(body, "chat")) {
      const match = matchWidget(checkedWidget(body.widget), made.list(), readStoredDashboardLayout(db).layout);
      if (match.saved || match.card) throw told(StaleWidgetError, "This widget is on the first screen already.");
    }
    return made.add({ widget: body.widget, id: optString(body, "id"), wish: optString(body, "wish"), createdAt: optDate(body, "createdAt") });
  }));
export const changeWidget = ({ ctx: { db }, params, body }: WidgetCall): Shown =>
  shown(db, writing(db, body, (made) => made.change(params[0]!, { widget: body.widget, wish: optString(body, "wish"), seen: reqString(body, "seen"), agreed: optBoolean(body, "agreed") })));
/** Answers with what it was, so that Undo can bring it back. */
export const removeWidget = ({ ctx: { db }, params, body }: WidgetCall): { removed: MadeWidget } => ({ removed: writing(db, body, (made) => made.remove(params[0]!, reqString(body, "seen"))) });

/** A click on the box of a task in a widget: the same edit as everywhere, with a receipt for Undo in the history of the record. */
export function checkOffInWidget({ ctx: { db }, body }: WidgetCall) {
  const id = reqString(body, "id");
  return db.transaction(() => {
    const task = db.getRecord(id);
    if (task?.type !== "task" || task.status === "done" || task.status === "archived") throw refuse(409, "This task is not open any more, so nothing was changed.");
    return { change: { recordId: id, title: task.title, receiptId: new ChangeReceipts(db).edit(id, { status: "done" }, "desktop_ui", { by: "widget" })! } };
  });
}
