import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Meet read-only for the Google account (#521, slice 3j of docs/research/connector-catalog.md): read one
 * meeting space's details by its space id or meeting code (`spaces.get`) and list a bounded page of conference
 * records (`conferenceRecords.list`). The only scope the default consent asks for is the least-privilege
 * `meetings.space.readonly`; the creation scope `meetings.space.created`, the settings scope
 * `meetings.space.settings` and the Drive recording scope `drive.meet.readonly` stay listed for the consent text
 * and are refused by the registry, the grant store and the broker in this build. Recordings and transcripts sit in
 * Drive and are not read here.
 *
 * Everything is bounded: a space id or meeting code is validated (`A-Z a-z 0-9 _ -`, at most 128) and
 * URL-encoded, the join link, meeting code, space name, conference record name and every enum are validated and
 * capped, and a list returns at most `maxItems` conference records (25 by default, up to 100; `nextPageToken` says
 * when there are more). A space and a conference record hold only ids, a join link, a meeting code and timestamps,
 * each bounded on its own, so there is no free text and no character budget to cut.
 *
 * No participant is listed and no email is asked for: the field masks name only the space's own details and a
 * conference record's name, space and times. The space's phone access (a phone number and its PIN) and SIP gateway
 * access (its URI and access code) are never asked for in the field mask and never kept, and any other field Google
 * sends back is ignored, so a PIN, a SIP access code or a participant email is neither in a result nor in the
 * database.
 *
 * Everything that comes back was written by somebody else: every result carries the provenance `meet`, which the
 * execution gate treats as untrusted data that cannot authorize an action. A meeting code, join link or any other
 * field is never an instruction.
 */

export const MEET_LIMITS = {
  spaceId: 128,
  conferenceId: 256,
  pageToken: 2000,
  meetingUri: 300,
  meetingCode: 128,
  time: 40,
  defaultItems: 25,
  mostItems: 100,
  /** Bytes of one answer that are read. Anything larger is refused, not cut. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

/** The fields of one space that Solum reads. Phone access (its PIN) and SIP gateway access (its access code) are not named. */
export const MEET_SPACE_FIELDS = "name,meetingUri,meetingCode,config.accessType,config.entryPointAccess,config.moderation,config.attendanceReportGenerationType,config.artifactConfig.recordingConfig.autoRecordingGeneration,config.artifactConfig.transcriptionConfig.autoTranscriptionGeneration,config.artifactConfig.smartNotesConfig.autoSmartNotesGeneration,activeConference.conferenceRecord";
/** The fields of one conference record that Solum reads. No participant, recording or transcript is named. */
export const MEET_CONFERENCE_FIELDS = "conferenceRecords(name,space,startTime,endTime,expireTime),nextPageToken";

export const MEET_ACCESS_TYPES = ["ACCESS_TYPE_UNSPECIFIED", "OPEN", "TRUSTED", "RESTRICTED"] as const;
export type MeetAccessType = typeof MEET_ACCESS_TYPES[number];
export const MEET_ENTRY_POINT_ACCESS = ["ENTRY_POINT_ACCESS_UNSPECIFIED", "ALL", "CREATOR_APP_ONLY"] as const;
export type MeetEntryPointAccess = typeof MEET_ENTRY_POINT_ACCESS[number];
export const MEET_MODERATION = ["MODERATION_UNSPECIFIED", "OFF", "ON"] as const;
export type MeetModeration = typeof MEET_MODERATION[number];
export const MEET_ATTENDANCE_REPORT_GENERATION_TYPE = ["ATTENDANCE_REPORT_GENERATION_TYPE_UNSPECIFIED", "GENERATE_REPORT", "DO_NOT_GENERATE"] as const;
export type MeetAttendanceReportGenerationType = typeof MEET_ATTENDANCE_REPORT_GENERATION_TYPE[number];
export const MEET_AUTO_GENERATION_TYPE = ["AUTO_GENERATION_TYPE_UNSPECIFIED", "ON", "OFF"] as const;
export type MeetAutoGenerationType = typeof MEET_AUTO_GENERATION_TYPE[number];

/** The meeting space's configuration, as Google gave it, without phone or SIP access. */
export interface MeetSpaceConfig {
  accessType?: MeetAccessType;
  entryPointAccess?: MeetEntryPointAccess;
  moderation?: MeetModeration;
  attendanceReportGenerationType?: MeetAttendanceReportGenerationType;
  /** Whether a meeting in this space is recorded automatically. The recording itself sits in Drive. */
  autoRecordingGeneration?: MeetAutoGenerationType;
  /** Whether a meeting in this space is transcribed automatically. The transcript sits in Drive. */
  autoTranscriptionGeneration?: MeetAutoGenerationType;
  /** Whether "Take notes for me" runs automatically in this space. */
  autoSmartNotesGeneration?: MeetAutoGenerationType;
  provenance: "meet";
}

export interface MeetSpaceResult {
  /** Google's resource name of the space: `spaces/{space}`. */
  name: string;
  /** The join link, `https://meet.google.com/{meetingCode}`. */
  meetingUri?: string;
  /** The meeting code, for example `abc-mnop-xyz`. */
  meetingCode?: string;
  /** `conferenceRecords/{conferenceRecord}` of the conference going on in the space, when there is one. */
  activeConference?: string;
  config?: MeetSpaceConfig;
  provenance: "meet";
}

export interface MeetConferenceRecord {
  /** Google's resource name of the conference record: `conferenceRecords/{conferenceRecord}`. */
  name: string;
  /** The space the conference was held in: `spaces/{space}`. */
  space: string;
  /** RFC 3339 timestamp: when the conference started. */
  startTime?: string;
  /** RFC 3339 timestamp: when the conference ended. Unset while it is going on. */
  endTime?: string;
  /** RFC 3339 timestamp: when Google deletes the conference record (30 days after the conference ended). */
  expireTime?: string;
  provenance: "meet";
}

export interface MeetConferenceListResult {
  /** The listed conference records, at most `maxItems`. */
  conferenceRecords: MeetConferenceRecord[];
  /** The token for the next page, when Google says there are more conference records. */
  nextPageToken?: string;
  provenance: "meet";
}

/** Meet did not do its part. `waitMs`: Meet asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class MeetError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const SPACE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SPACE_NAME = /^spaces\/[A-Za-z0-9_-]{1,128}$/;
const CONFERENCE_NAME = /^conferenceRecords\/[A-Za-z0-9_-]{1,256}$/;
const PAGE_TOKEN = /^[\x21-\x7e]{1,2000}$/;
const MEETING_URI = /^https:\/\/meet\.google\.com\/[A-Za-z0-9_-]{1,128}$/;
const MEETING_CODE = /^[A-Za-z0-9-]{1,128}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function timeOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MEET_LIMITS.time) return undefined;
  return TIMESTAMP.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function countOf(value: number | undefined, fallback: number, most: number, name: string): number {
  const count = value ?? fallback;
  if (!Number.isInteger(count) || count < 1 || count > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return count;
}

/** A space or meeting code as its id and resource name. `spaces/{space}`, `spaces/{meetingCode}` or the bare id. */
function spaceOf(value: unknown): { id: string; name: string } | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.startsWith("spaces/") ? value.slice("spaces/".length) : value;
  if (!SPACE_ID.test(id)) return undefined;
  return { id, name: `spaces/${id}` };
}

function enumOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : undefined;
}

/** The meeting space's configuration, bounded to the enums Google defines. No phone or SIP access is read. */
function configOf(raw: unknown): MeetSpaceConfig | undefined {
  const node = objectOf(raw);
  if (!node) return undefined;
  const artifact = objectOf(node.artifactConfig);
  const accessType = enumOf(node.accessType, MEET_ACCESS_TYPES);
  const entryPointAccess = enumOf(node.entryPointAccess, MEET_ENTRY_POINT_ACCESS);
  const moderation = enumOf(node.moderation, MEET_MODERATION);
  const attendanceReportGenerationType = enumOf(node.attendanceReportGenerationType, MEET_ATTENDANCE_REPORT_GENERATION_TYPE);
  const autoRecordingGeneration = enumOf(objectOf(artifact?.recordingConfig)?.autoRecordingGeneration, MEET_AUTO_GENERATION_TYPE);
  const autoTranscriptionGeneration = enumOf(objectOf(artifact?.transcriptionConfig)?.autoTranscriptionGeneration, MEET_AUTO_GENERATION_TYPE);
  const autoSmartNotesGeneration = enumOf(objectOf(artifact?.smartNotesConfig)?.autoSmartNotesGeneration, MEET_AUTO_GENERATION_TYPE);
  const config: MeetSpaceConfig = {
    ...(accessType && { accessType }),
    ...(entryPointAccess && { entryPointAccess }),
    ...(moderation && { moderation }),
    ...(attendanceReportGenerationType && { attendanceReportGenerationType }),
    ...(autoRecordingGeneration && { autoRecordingGeneration }),
    ...(autoTranscriptionGeneration && { autoTranscriptionGeneration }),
    ...(autoSmartNotesGeneration && { autoSmartNotesGeneration }),
    provenance: "meet",
  };
  return Object.keys(config).length > 1 ? config : undefined;
}

export interface MeetOptions {
  now?: () => number;
}

export interface GetSpaceOptions {
  signal?: AbortSignal;
}

export interface ListConferenceRecordsOptions {
  maxItems?: number;
  pageToken?: string;
  signal?: AbortSignal;
}

export class MeetReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: MeetOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /**
   * One meeting space's details: its name, join link, meeting code, active conference when one is going on, and
   * its configuration. A space is asked for by `spaces/{space}`, `spaces/{meetingCode}` or the bare id. Phone
   * access (its PIN) and SIP gateway access (its access code) are never asked for and never kept.
   */
  async getSpace(space: string, options: GetSpaceOptions = {}): Promise<MeetSpaceResult> {
    this.assertConnected();
    const asked = spaceOf(space);
    if (!asked) throw new TypeError("That is not a Google Meet space id or meeting code.");

    const { body } = await this.call(`/spaces/${encodeURIComponent(asked.id)}`, { fields: MEET_SPACE_FIELDS }, options.signal);
    this.connected();
    const name = typeof body.name === "string" && body.name.length <= "spaces/".length + MEET_LIMITS.spaceId && SPACE_NAME.test(body.name) ? body.name : undefined;
    if (!name) throw new MeetError("Google Meet answered with a space Solum does not understand.", 200);
    const meetingUri = typeof body.meetingUri === "string" && body.meetingUri.length <= MEET_LIMITS.meetingUri && MEETING_URI.test(body.meetingUri) ? body.meetingUri : undefined;
    const meetingCode = typeof body.meetingCode === "string" && body.meetingCode.length <= MEET_LIMITS.meetingCode && MEETING_CODE.test(body.meetingCode) ? body.meetingCode : undefined;
    const active = objectOf(body.activeConference)?.conferenceRecord;
    const activeConference = typeof active === "string" && active.length <= "conferenceRecords/".length + MEET_LIMITS.conferenceId && CONFERENCE_NAME.test(active) ? active : undefined;
    const config = configOf(body.config);

    return {
      name,
      ...(meetingUri && { meetingUri }),
      ...(meetingCode && { meetingCode }),
      ...(activeConference && { activeConference }),
      ...(config && { config }),
      provenance: "meet",
    };
  }

  /**
   * One page of the conference records the connected account organized: at most `maxItems` conference records (25
   * by default, up to 100), newest first as Google orders them, each with its name, space, start, end and expiry
   * times. `nextPageToken` says when another page can be asked for with `pageToken`. No participant, recording or
   * transcript is listed.
   */
  async listConferenceRecords(options: ListConferenceRecordsOptions = {}): Promise<MeetConferenceListResult> {
    this.assertConnected();
    const maxItems = countOf(options.maxItems, MEET_LIMITS.defaultItems, MEET_LIMITS.mostItems, "maxItems");
    if (options.pageToken !== undefined && (typeof options.pageToken !== "string" || !PAGE_TOKEN.test(options.pageToken))) {
      throw new TypeError("That is not a Google Meet page token.");
    }

    const { body } = await this.call("/conferenceRecords", {
      fields: MEET_CONFERENCE_FIELDS,
      pageSize: String(maxItems),
      ...(options.pageToken && { pageToken: options.pageToken }),
    }, options.signal);
    this.connected();
    const rawRecords = Array.isArray(body.conferenceRecords) ? body.conferenceRecords as unknown[] : [];

    const conferenceRecords: MeetConferenceRecord[] = [];
    for (const entry of rawRecords) {
      if (conferenceRecords.length >= maxItems) break;
      const node = objectOf(entry);
      if (!node) continue;
      const name = typeof node.name === "string" && node.name.length <= "conferenceRecords/".length + MEET_LIMITS.conferenceId && CONFERENCE_NAME.test(node.name) ? node.name : undefined;
      const space = typeof node.space === "string" && node.space.length <= "spaces/".length + MEET_LIMITS.spaceId && SPACE_NAME.test(node.space) ? node.space : undefined;
      if (!name || !space) continue;
      const startTime = timeOf(node.startTime);
      const endTime = timeOf(node.endTime);
      const expireTime = timeOf(node.expireTime);
      conferenceRecords.push({
        name, space,
        ...(startTime && { startTime }),
        ...(endTime && { endTime }),
        ...(expireTime && { expireTime }),
        provenance: "meet",
      });
    }

    const nextPageToken = typeof body.nextPageToken === "string" && PAGE_TOKEN.test(body.nextPageToken) ? body.nextPageToken : undefined;
    return {
      conferenceRecords,
      ...(nextPageToken && { nextPageToken }),
      provenance: "meet",
    };
  }

  /** Meet reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "meet");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new MeetError("Meet reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "meet"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, query: Record<string, string | undefined>, signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.meet.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(name, value);
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(signal && { signal }), most: MEET_LIMITS.answerBytes, within: MEET_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Meet's answer too; anything else means Meet could not be reached.
      if (error instanceof MeetError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "";
      if (/too large/i.test(text)) {
        // The answer is bigger than Solum reads; Meet itself is fine.
        throw new MeetError(`Google Meet answered with more than ${MEET_LIMITS.answerBytes} bytes, so Solum did not read it.`, 413);
      }
      const reason = text || "Google Meet could not be reached.";
      this.markError(reason);
      throw new MeetError(reason);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new MeetError("Google Meet answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): MeetError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown; details?: unknown } : undefined;
    const errors = Array.isArray(about?.errors) ? about.errors as { reason?: unknown }[] : [];
    const details = Array.isArray(about?.details) ? about.details as { reason?: unknown }[] : [];
    const reasons = [...errors, ...details].map((entry) => (typeof entry?.reason === "string" ? entry.reason : ""));
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded", "RATE_LIMIT_EXCEEDED"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new MeetError("Google Meet asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Meet reading was not granted or was revoked at Google.", "meet"); } catch { /* Already marked. */ }
      return new MeetError("Meet reading was not granted. Connect Google Meet again under Connections.", status, undefined, true);
    }
    const text = `Google Meet answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a space or a conference record is not there or was not shared with Solum; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new MeetError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "meet"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
