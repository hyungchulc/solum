import { inEnglish, withText, type SolumText } from "@solum/core";

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const refuse = (status: number, key: SolumText["key"], params?: SolumText["params"]) => {
  const text = { key, ...(params && { params }) };
  return withText(new HttpError(status, inEnglish(text)), text);
};
