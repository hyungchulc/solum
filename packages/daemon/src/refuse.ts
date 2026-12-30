import { inEnglish, withText, type SolumText } from "@solum/core";

export class HttpError extends Error {
  /** Safe extra response fields, such as a count-only model reference summary. Never put secrets or chat text here. */
  constructor(readonly status: number, message: string, readonly extra?: Record<string, unknown>) {
    super(message);
  }
}

export const refuse = (status: number, key: SolumText["key"], params?: SolumText["params"]) => {
  const text = { key, ...(params && { params }) };
  return withText(new HttpError(status, inEnglish(text)), text);
};
