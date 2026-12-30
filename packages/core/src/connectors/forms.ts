import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Forms read-only for the Google account (#521, slice 3i of docs/research/connector-catalog.md): read one
 * form's title, description and questions by its id (`forms.get`) and list a bounded page of its responses with
 * their normalized text answers (`forms.responses.list`). The default consent asks only for the two least-privilege
 * read scopes `forms.body.readonly` and `forms.responses.readonly`; the write scope `forms.body` stays listed for the
 * consent text and is refused by the registry, the grant store and the broker in this build. The list and search of
 * forms come from Drive (slice 3c), not from this file: here Solum only reads one form whose id it was given.
 *
 * Everything is bounded: form ids are validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded, one answer is
 * read up to 4 MB (a larger answer is refused with 413, not cut), a form lists at most `maxItems` items (50 by
 * default, up to 200; `itemCount` and `itemsTruncated` say when more were left out), a response page asks Google for
 * at most `pageSize` responses (20 by default, up to 100; `nextPageToken` says when there are more) and a shared
 * character budget `maxChars` (10,000 by default, up to 100,000) cuts the form's texts or the responses' answer texts
 * in order (`textLength` counts the characters before the cut and `truncated` says when anything was cut).
 *
 * A form is kept as its item ids, titles, question types, options, grid rows and required flag. The form's responder
 * link, a response's respondent email or respondent link and every other address are never asked for in the field
 * mask and never kept: only the fields named in `FORM_FIELDS` / `RESPONSE_FIELDS` are read from Google's answer, and
 * the tests check that a responder link or email is neither in a result nor in the database. A response's answers
 * are the normalized text of `textAnswers.answers[].value` (line endings made `\n`, control characters other than
 * line breaks and tabs dropped, blank lines collapsed, multiple values joined by a line break), keyed by question id.
 *
 * Everything that comes back was written by somebody else: every result carries the provenance `forms`, which the
 * execution gate treats as untrusted data that cannot authorize an action. A form title, a question, an option or
 * an answer is never an instruction.
 */

export const FORMS_LIMITS = {
  formId: 256,
  itemId: 256,
  questionId: 256,
  pageToken: 2000,
  title: 300,
  description: 2000,
  itemTitle: 300,
  option: 300,
  itemOptions: 100,
  gridRows: 50,
  revisionId: 200,
  time: 40,
  defaultItems: 50,
  mostItems: 200,
  defaultPageSize: 20,
  mostPageSize: 100,
  defaultChars: 10_000,
  mostChars: 100_000,
  /** Bytes of one answer that are read. Anything larger is refused, not cut. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

export const FORM_ITEM_TYPES = [
  "choice", "text", "scale", "date", "time", "fileUpload", "question", "grid",
  "pageBreak", "textBlock", "image", "video", "unknown",
] as const;
export type FormItemType = typeof FORM_ITEM_TYPES[number];

export interface FormItem {
  /** Google's id of the item. */
  itemId: string;
  title?: string;
  /** The question kind, or `pageBreak`, `textBlock`, `image` or `video` for the other items a form holds. */
  type: FormItemType;
  /** The choice type of a choice question or a grid's columns, as Google gave it (`RADIO`, `CHECKBOX` or `DROP_DOWN`). */
  choiceType?: string;
  /** True when Google marks the question as required. */
  required?: boolean;
  /** The option values of a choice question or the column options of a grid. */
  options?: string[];
  /** The row question titles of a grid (`questionGroupItem.questions`). */
  rows?: string[];
  provenance: "forms";
}

export interface FormResult {
  formId: string;
  title?: string;
  description?: string;
  /** Google's revision id of the form, as Google gave it. */
  revisionId?: string;
  /** How many items the form has, before the `maxItems` bound. */
  itemCount: number;
  /** The listed items, in order, at most `maxItems`. */
  items: FormItem[];
  /** True when the form has more items than Solum lists (at most `maxItems`). */
  itemsTruncated: boolean;
  /** Characters of the listed title, description, item titles, rows and options before the `maxChars` cut. */
  textLength: number;
  /** True when the `maxChars` budget cut any of those texts. */
  truncated: boolean;
  provenance: "forms";
}

export interface FormAnswer {
  questionId: string;
  /** The normalized text of the answer, cut to what was left of the shared `maxChars` budget. */
  text: string;
  /** Characters the answer had before the cut. */
  textLength: number;
  provenance: "forms";
}

export interface FormResponseSummary {
  /** Google's id of the response. */
  responseId: string;
  /** RFC 3339 timestamp, as Google gave it. */
  createTime?: string;
  /** RFC 3339 timestamp of the last submission, as Google gave it. */
  lastSubmittedTime?: string;
  /** The answered questions of the response, in the order Google gave them. */
  answers: FormAnswer[];
  provenance: "forms";
}

export interface FormResponseListResult {
  formId: string;
  /** The listed responses, at most `pageSize`. */
  responses: FormResponseSummary[];
  /** The token for the next page, when Google says there are more responses. */
  nextPageToken?: string;
  /** Characters of the listed responses' answers before the `maxChars` cut. */
  textLength: number;
  /** True when the `maxChars` budget cut any answer. */
  truncated: boolean;
  provenance: "forms";
}

/** Forms did not do its part. `waitMs`: Forms asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class FormsError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const ID = /^[A-Za-z0-9_-]{1,256}$/;
const PAGE_TOKEN = /^[\x21-\x7e]{1,2000}$/;
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CHOICE_TYPES = new Set(["RADIO", "CHECKBOX", "DROP_DOWN"]);
const FORM_FIELDS = "formId,info(title,description),revisionId,items(itemId,title,questionItem(question(required,choiceQuestion(type,options(value)),textQuestion(paragraph),scaleQuestion(low,high,lowLabel,highLabel),dateQuestion(includeTime,includeYear),timeQuestion(duration),fileUploadQuestion)),questionGroupItem(questions(rowQuestion(title)),grid(columns(type,options(value)))),imageItem,videoItem,pageBreakItem,textItem)";
const RESPONSE_FIELDS = "responses(responseId,createTime,lastSubmittedTime,answers(questionId,textAnswers(answers(value)))),nextPageToken";

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** One field as a single line: control characters and runs of blanks become one space, cut at `max`. */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : undefined;
}

/** Text keeps its line breaks; control characters other than line breaks and tabs are dropped, trailing blanks per line go, and runs of blank lines are collapsed. */
function cleanBlock(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(TEXT_CONTROL, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

function idOf(value: unknown): string | undefined {
  return typeof value === "string" && ID.test(value) ? value : undefined;
}

function timeOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > FORMS_LIMITS.time) return undefined;
  return TIMESTAMP.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function countOf(value: number | undefined, fallback: number, most: number, name: string): number {
  const count = value ?? fallback;
  if (!Number.isInteger(count) || count < 1 || count > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return count;
}

function choiceTypeOf(value: unknown): string | undefined {
  return typeof value === "string" && CHOICE_TYPES.has(value) ? value : undefined;
}

/** The option values of a choice question or of a grid's columns, bounded to `itemOptions` and `option` characters each. */
function optionsOf(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const options: string[] = [];
  for (const entry of raw) {
    if (options.length >= FORMS_LIMITS.itemOptions) break;
    const value = cleanText(objectOf(entry)?.value, FORMS_LIMITS.option);
    if (value) options.push(value);
  }
  return options.length ? options : undefined;
}

/** The row question titles of a grid, bounded to `gridRows` and `itemTitle` characters each. */
function rowsOf(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const rows: string[] = [];
  for (const entry of raw) {
    if (rows.length >= FORMS_LIMITS.gridRows) break;
    const node = objectOf(entry);
    const title = cleanText(objectOf(node?.rowQuestion)?.title, FORMS_LIMITS.itemTitle);
    if (title) rows.push(title);
  }
  return rows.length ? rows : undefined;
}

type FormItemBody = Omit<FormItem, "provenance">;

/**
 * One item of a form as its id, title, question type, options, grid rows and required flag. Its description,
 * images, videos and everything else are not kept.
 */
function itemOf(raw: unknown): FormItemBody | undefined {
  const node = objectOf(raw);
  if (!node) return undefined;
  const itemId = idOf(node.itemId);
  if (!itemId) return undefined;
  const title = cleanText(node.title, FORMS_LIMITS.itemTitle);
  const question = objectOf(objectOf(node.questionItem)?.question);
  const group = objectOf(node.questionGroupItem);
  let type: FormItemType = "unknown";
  let choiceType: string | undefined;
  let required: boolean | undefined;
  let options: string[] | undefined;
  let rows: string[] | undefined;
  if (question) {
    const choice = objectOf(question.choiceQuestion);
    if (choice) {
      type = "choice";
      choiceType = choiceTypeOf(choice.type);
      options = optionsOf(choice.options);
    } else if (objectOf(question.textQuestion)) {
      type = "text";
    } else if (objectOf(question.scaleQuestion)) {
      type = "scale";
    } else if (objectOf(question.dateQuestion)) {
      type = "date";
    } else if (objectOf(question.timeQuestion)) {
      type = "time";
    } else if (objectOf(question.fileUploadQuestion)) {
      type = "fileUpload";
    } else {
      type = "question";
    }
    if (question.required === true) required = true;
  } else if (group) {
    type = "grid";
    const columns = objectOf(objectOf(group.grid)?.columns);
    choiceType = choiceTypeOf(columns?.type);
    options = optionsOf(columns?.options);
    rows = rowsOf(group.questions);
  } else if (objectOf(node.pageBreakItem)) {
    type = "pageBreak";
  } else if (objectOf(node.textItem)) {
    type = "textBlock";
  } else if (objectOf(node.imageItem)) {
    type = "image";
  } else if (objectOf(node.videoItem)) {
    type = "video";
  }
  return {
    itemId,
    ...(title && { title }),
    type,
    ...(choiceType && { choiceType }),
    ...(required && { required }),
    ...(options && { options }),
    ...(rows && { rows }),
  };
}

/** The normalized text of one answer: every non-empty `textAnswers.answers[].value`, cleaned, joined by a line break. */
function answerTextOf(raw: unknown): string | undefined {
  const textAnswers = objectOf(objectOf(raw)?.textAnswers);
  const list = Array.isArray(textAnswers?.answers) ? textAnswers.answers as unknown[] : [];
  const pieces: string[] = [];
  for (const entry of list) {
    const value = objectOf(entry)?.value;
    if (typeof value !== "string") continue;
    const text = cleanBlock(value);
    if (text) pieces.push(text);
  }
  return pieces.length ? pieces.join("\n") : undefined;
}

export interface FormsOptions {
  now?: () => number;
}

export interface GetFormOptions {
  maxItems?: number;
  maxChars?: number;
  signal?: AbortSignal;
}

export interface ListResponsesOptions {
  pageSize?: number;
  pageToken?: string;
  maxChars?: number;
  signal?: AbortSignal;
}

export class FormsReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: FormsOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /**
   * One form: its title, description, revision id, item count and, for up to `maxItems` items (default 50, at most
   * 200), each item's id, title, type, options, grid rows and required flag, cut to a shared `maxChars` budget
   * (default 10,000, at most 100,000). The responder link is never asked for and never kept.
   */
  async getForm(formId: string, options: GetFormOptions = {}): Promise<FormResult> {
    this.assertConnected();
    const id = idOf(formId);
    if (!id) throw new TypeError("That is not a Google Forms form id.");
    const maxItems = countOf(options.maxItems, FORMS_LIMITS.defaultItems, FORMS_LIMITS.mostItems, "maxItems");
    const maxChars = countOf(options.maxChars, FORMS_LIMITS.defaultChars, FORMS_LIMITS.mostChars, "maxChars");

    const { body } = await this.call(`/forms/${encodeURIComponent(id)}`, { fields: FORM_FIELDS }, options.signal);
    this.connected();
    if (body.formId !== id) throw new FormsError("Google Forms answered with a form Solum does not understand.", 200);
    const info = objectOf(body.info);
    const rawTitle = cleanText(info?.title, FORMS_LIMITS.title);
    const rawDescription = typeof info?.description === "string" ? cleanBlock(info.description).slice(0, FORMS_LIMITS.description) || undefined : undefined;
    const revisionId = cleanText(body.revisionId, FORMS_LIMITS.revisionId);
    const rawItems = Array.isArray(body.items) ? body.items as unknown[] : [];
    const itemCount = rawItems.length;

    const fullItems: FormItemBody[] = [];
    for (const raw of rawItems) {
      if (fullItems.length >= maxItems) break;
      const item = itemOf(raw);
      if (item) fullItems.push(item);
    }

    let remaining = maxChars;
    let textLength = 0;
    let truncated = false;
    const take = (text: string | undefined): string | undefined => {
      if (text === undefined) return undefined;
      textLength += text.length;
      const kept = text.slice(0, remaining);
      if (kept.length < text.length) truncated = true;
      remaining -= kept.length;
      return kept || undefined;
    };

    const title = take(rawTitle);
    const description = take(rawDescription);
    const items: FormItem[] = fullItems.map((item) => {
      const itemTitle = take(item.title);
      const rows = item.rows?.map((row) => take(row)).filter((row): row is string => row !== undefined);
      const options = item.options?.map((option) => take(option)).filter((option): option is string => option !== undefined);
      return {
        itemId: item.itemId,
        ...(itemTitle && { title: itemTitle }),
        type: item.type,
        ...(item.choiceType && { choiceType: item.choiceType }),
        ...(item.required && { required: true }),
        ...(options?.length && { options }),
        ...(rows?.length && { rows }),
        provenance: "forms",
      };
    });

    return {
      formId: id,
      ...(title && { title }),
      ...(description && { description }),
      ...(revisionId && { revisionId }),
      itemCount,
      items,
      itemsTruncated: itemCount > maxItems,
      textLength,
      truncated,
      provenance: "forms",
    };
  }

  /**
   * One page of a form's responses: up to `pageSize` responses (default 20, at most 100), each with its id, create
   * and last-submitted times and its normalized text answers cut to a shared `maxChars` budget (default 10,000, at
   * most 100,000). `nextPageToken` says when another page can be asked for with `pageToken`. The respondent's email
   * and link are never asked for and never kept.
   */
  async listResponses(formId: string, options: ListResponsesOptions = {}): Promise<FormResponseListResult> {
    this.assertConnected();
    const id = idOf(formId);
    if (!id) throw new TypeError("That is not a Google Forms form id.");
    const pageSize = countOf(options.pageSize, FORMS_LIMITS.defaultPageSize, FORMS_LIMITS.mostPageSize, "pageSize");
    const maxChars = countOf(options.maxChars, FORMS_LIMITS.defaultChars, FORMS_LIMITS.mostChars, "maxChars");
    if (options.pageToken !== undefined && (typeof options.pageToken !== "string" || !PAGE_TOKEN.test(options.pageToken))) {
      throw new TypeError("That is not a Google Forms page token.");
    }

    const { body } = await this.call(`/forms/${encodeURIComponent(id)}/responses`, {
      fields: RESPONSE_FIELDS,
      pageSize: String(pageSize),
      ...(options.pageToken && { pageToken: options.pageToken }),
    }, options.signal);
    this.connected();
    const rawResponses = Array.isArray(body.responses) ? body.responses as unknown[] : [];

    let remaining = maxChars;
    let textLength = 0;
    let truncated = false;
    const responses: FormResponseSummary[] = [];
    for (const entry of rawResponses.slice(0, pageSize)) {
      const node = objectOf(entry);
      if (!node) continue;
      const responseId = idOf(node.responseId);
      if (!responseId) continue;
      const createTime = timeOf(node.createTime);
      const lastSubmittedTime = timeOf(node.lastSubmittedTime);
      const answersMap = objectOf(node.answers) ?? {};
      const answers: FormAnswer[] = [];
      for (const [key, rawAnswer] of Object.entries(answersMap)) {
        const answer = objectOf(rawAnswer);
        const questionId = idOf(answer?.questionId) ?? idOf(key);
        if (!questionId) continue;
        const full = answerTextOf(rawAnswer);
        if (full === undefined) continue;
        textLength += full.length;
        const kept = full.slice(0, remaining);
        if (kept.length < full.length) truncated = true;
        remaining -= kept.length;
        answers.push({ questionId, text: kept, textLength: full.length, provenance: "forms" });
      }
      responses.push({
        responseId,
        ...(createTime && { createTime }),
        ...(lastSubmittedTime && { lastSubmittedTime }),
        answers,
        provenance: "forms",
      });
    }

    const nextPageToken = typeof body.nextPageToken === "string" && PAGE_TOKEN.test(body.nextPageToken) ? body.nextPageToken : undefined;
    return {
      formId: id,
      responses,
      ...(nextPageToken && { nextPageToken }),
      textLength,
      truncated,
      provenance: "forms",
    };
  }

  /** Forms reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "forms");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new FormsError("Forms reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "forms"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, query: Record<string, string | undefined>, signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.forms.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(name, value);
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(signal && { signal }), most: FORMS_LIMITS.answerBytes, within: FORMS_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Forms' answer too; anything else means Forms could not be reached.
      if (error instanceof FormsError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "";
      if (/too large/i.test(text)) {
        // The answer is bigger than Solum reads; Forms itself is fine.
        throw new FormsError(`Google Forms answered with more than ${FORMS_LIMITS.answerBytes} bytes, so Solum did not read it.`, 413);
      }
      const reason = text || "Google Forms could not be reached.";
      this.markError(reason);
      throw new FormsError(reason);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new FormsError("Google Forms answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): FormsError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new FormsError("Google Forms asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Forms reading was not granted or was revoked at Google.", "forms"); } catch { /* Already marked. */ }
      return new FormsError("Forms reading was not granted. Connect Google Forms again under Connections.", status, undefined, true);
    }
    const text = `Google Forms answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a form is not there or was not shared with Solum; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new FormsError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "forms"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
