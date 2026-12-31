import type { PluginAction, PluginBlock, PluginField, PluginOutcome, PluginView } from "./sdk.js";

/** What a plugin has given is not what the SDK says. For its author, in English. */
export class PluginShapeError extends Error {}

const TEXT = 10_000, TITLE = 300, BLOCKS = 50, ROWS = 500, COLUMNS = 12, FIELDS = 30, OPTIONS = 200, NAME = 60;
const FIELD_TYPES: readonly PluginField["type"][] = ["text", "multiline", "number", "date", "checkbox", "choice"];

export function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new PluginShapeError(`${what} must be an object.`);
  return value as Record<string, unknown>;
}
export function text(value: unknown, what: string, longest: number): string {
  if (typeof value !== "string" || value.length > longest) throw new PluginShapeError(`${what} must be a text with at most ${longest} characters.`);
  return value;
}
function name(value: unknown, what: string): string {
  const given = text(value, what, NAME);
  // It becomes a key of an object.
  if (!given || given === "__proto__") throw new PluginShapeError(`${what} is missing.`);
  return given;
}
export function list(value: unknown, what: string, longest: number): unknown[] {
  if (!Array.isArray(value) || value.length > longest) throw new PluginShapeError(`${what} must be a list with at most ${longest} entries.`);
  return value;
}
/** An object can have a `toString` that is no function, and then `String` fails with words of its own. */
const shown = (value: unknown) => (typeof value === "string" ? value.slice(0, 40) : "?");
const unique = (names: string[], what: string) => { if (new Set(names).size !== names.length) throw new PluginShapeError(`${what} must differ.`); };

function field(raw: unknown): PluginField {
  const given = object(raw, "A field"), { type, value } = given;
  if (!FIELD_TYPES.includes(type as PluginField["type"])) throw new PluginShapeError(`A field has the type "${shown(type)}". There are only: ${FIELD_TYPES.join(", ")}.`);
  const kind = type === "checkbox" ? "boolean" : type === "number" ? "number" : "string";
  if (value !== undefined && (typeof value !== kind || (kind === "number" && !Number.isFinite(value)))) throw new PluginShapeError(`The value of a field with the type "${type as string}" must be a ${kind}.`);
  if (kind === "string" && value !== undefined) text(value, "The value of a field", TEXT);
  const options = type === "choice" ? list(given.options, "The options of a choice", OPTIONS).map((item) => {
    const option = object(item, "An option");
    return { value: text(option.value, "The value of an option", TITLE), label: text(option.label, "The label of an option", TITLE) };
  }) : undefined;
  if (options) unique(options.map((option) => option.value), "The values of the options");
  return {
    name: name(given.name, "The name of a field"), label: text(given.label, "The label of a field", TITLE), type: type as PluginField["type"],
    ...(value !== undefined && { value: value as string | number | boolean }), ...(given.required === true && { required: true }), ...(options && { options }),
  };
}

function block(raw: unknown): PluginBlock {
  const given = object(raw, "A block");
  switch (given.type) {
    case "text": {
      const { style } = given;
      if (style !== undefined && style !== "normal" && style !== "heading" && style !== "muted") throw new PluginShapeError("The style of a text must be normal, heading or muted.");
      return { type: "text", text: text(given.text, "A text", TEXT), ...(style && { style }) };
    }
    case "list": return { type: "list", items: list(given.items, "A list", ROWS).map((item) => {
      const { title, detail } = object(item, "An entry of a list");
      return { title: text(title, "The title of an entry", TITLE), ...(detail !== undefined && { detail: text(detail, "The detail of an entry", TEXT) }) };
    }) };
    case "table": {
      const columns = list(given.columns, "The columns of a table", COLUMNS).map((column) => text(column, "A column", TITLE));
      return { type: "table", columns, rows: list(given.rows, "The rows of a table", ROWS).map((row) => {
        const cells = list(row, "A row", COLUMNS);
        if (cells.length !== columns.length) throw new PluginShapeError("Each row of a table must have as many cells as there are columns.");
        return cells.map((cell) => (typeof cell === "number" && Number.isFinite(cell) ? cell : text(cell, "A cell", TITLE)));
      }) };
    }
    case "form": {
      const fields = list(given.fields, "The fields of a form", FIELDS).map(field);
      unique(fields.map((item) => item.name), "The names of the fields");
      return { type: "form", id: name(given.id, "The id of a form"), submit: name(given.submit, "The submit label of a form"), fields };
    }
    case "button": return { type: "button", id: name(given.id, "The id of a button"), label: name(given.label, "The label of a button") };
    default: throw new PluginShapeError(`There is no block of the type "${shown(given.type)}".`);
  }
}

/** Only what the SDK knows comes out, so nothing else of a plugin gets to the app. */
export function checkView(raw: unknown): PluginView {
  const blocks = list(object(raw, "A panel").blocks, "The blocks of a panel", BLOCKS).map(block);
  unique(blocks.flatMap((item) => (item.type === "form" || item.type === "button" ? [item.id] : [])), "The ids of the buttons and forms");
  return { blocks };
}

export function checkOutcome(raw: unknown, panels: readonly string[]): Exclude<PluginOutcome, void> | null {
  if (raw === null || raw === undefined) return null;
  const { message, panel } = object(raw, "What a command returns");
  if (panel !== undefined) {
    if (typeof panel !== "string" || !panels.includes(panel)) throw new PluginShapeError("A command wants to open a panel that is not in the manifest.");
    return { panel };
  }
  return { message: text(message, "The message of a command", TEXT) };
}

/** From the app. It has only what the user has pressed or written. */
export function checkAction(id: unknown, values: unknown): PluginAction {
  const given = Object.entries(object(values ?? {}, "values"));
  if (given.length > FIELDS) throw new PluginShapeError("These are too many values.");
  return { id: name(id, "action"), values: Object.fromEntries(given.map(([key, value]) => {
    if (typeof value === "string") text(value, "A value", TEXT);
    else if (typeof value !== "boolean" && !(typeof value === "number" && Number.isFinite(value))) throw new PluginShapeError("A value must be a text, a number or a yes or no.");
    return [name(key, "The name of a value"), value as string | number | boolean];
  })) };
}
