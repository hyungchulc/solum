// The desktop app imports this file too, so it is by itself.

const FORM = /^-?\d{1,5}(?:, -?\d{1,5}){0,19}$/;
/** The property `alarms` of a record as minutes before its date. Nothing for a text that is none, because a person can have a property of that name too. */
export const alarmsIn = (value: unknown): number[] => (typeof value === "string" && FORM.test(value) ? value.split(", ").map(Number) : []);
/** The same in the one form in which two of them are compared. Empty for none. */
export const alarmList = (value: unknown): string => [...new Set(alarmsIn(value))].sort((a, b) => a - b).join(", ");
