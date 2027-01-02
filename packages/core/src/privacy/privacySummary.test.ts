import { describe, expect, it } from "vitest";
import { DEFAULT_SOLUM_SETTINGS } from "../settings/settings.js";
import type { SolumSettings } from "../types.js";
import {
  buildPrivacySummary, privacySummaryLine, privacySummaryMarkdown, privacySummarySetting, privacySummaryText, PRIVACY_SUMMARY_TEXTS,
  type PrivacyLocale, type PrivacySummaryInput, type PrivacyTextKey,
} from "./privacySummary.js";
import { LANGUAGES } from "../languages.js";
import { MORE_SUMMARY_TEXTS } from "./summaryTexts/index.js";

function input(overrides: Partial<PrivacySummaryInput> = {}): PrivacySummaryInput {
  return {
    appVersion: "0.1.0",
    generatedAt: "2026-12-29T05:00:00.000Z",
    settings: structuredClone(DEFAULT_SOLUM_SETTINGS),
    database: { bytes: 12 * 1_048_576, encrypted: false, filePermissionsPrivate: true },
    counts: { records: 42, chats: 7, chatMessages: 31, memoryPages: 88, captures: 120, meetings: 3, attachments: 9, trash: 2 },
    backups: { encrypted: false, folder: "this-computer" },
    models: {
      providers: [{ id: "claude", available: true, usedLast30Days: 12 }, { id: "codex", available: false, usedLast30Days: 0 }],
      ollama: "this-computer",
    },
    mcp: { servers: { enabled: 1, programs: 0, remoteAddresses: 1, toolsAsk: 2, toolsFree: 0 } },
    messengers: [{ id: "telegram", enabled: true }],
    ...overrides,
  };
}

const withSettings = (patch: (settings: SolumSettings) => void): SolumSettings => {
  const settings = structuredClone(DEFAULT_SOLUM_SETTINGS);
  patch(settings);
  return settings;
};

const keyed = (summary: ReturnType<typeof buildPrivacySummary>) => Object.fromEntries(summary.items.map((item) => [item.id, item]));

describe("privacy at a glance", () => {
  it("has every fixed sentence in each language, and every placeholder is filled", () => {
    for (const [key, texts] of Object.entries(PRIVACY_SUMMARY_TEXTS)) {
      for (const locale of LANGUAGES) {
        expect(privacySummaryText(key as PrivacyTextKey, locale), `${key} ${locale}`).toBeTruthy();
      }
      // Both the same placeholders in every language, and only the fixed names that take a number (or the
      // header's version/date/setting). No sentence has a hole for a name, path, title or other text.
      const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();
      const numeric = ["count", "messages", "megabytes", "used", "days", "captureDays", "kept", "apps", "notificationApps", "notificationKeywords", "servers", "programs", "remote", "ask", "free", "version", "date", "setting"];
      for (const locale of LANGUAGES) expect(holes(privacySummaryText(key as PrivacyTextKey, locale)), `${key} ${locale}`).toEqual(holes(texts.en));
      for (const name of holes(texts.en)) expect(numeric, `${key} {${name}}`).toContain(name);
    }
    const summary = buildPrivacySummary(input());
    for (const item of summary.items) {
      for (const locale of LANGUAGES) {
        const line = privacySummaryLine(item, locale);
        expect(line, `${item.id} ${locale}`).not.toMatch(/\{\w+\}/);
      }
    }
    // A sentence that a language does not have yet is in English, and none has one that is not in the list.
    for (const texts of Object.values(MORE_SUMMARY_TEXTS)) expect(Object.keys(texts).filter((key) => !Object.hasOwn(PRIVACY_SUMMARY_TEXTS, key))).toEqual([]);
    expect(privacySummarySetting({ setting: "privacy.sentRetentionDays" }, "ko")).toBe("(설정: privacy.sentRetentionDays)");
  });

  it("gives the four groups, the tags and the settings for defaults", () => {
    const summary = buildPrivacySummary(input());
    expect(summary.version).toBe(1);
    expect(summary.items.map((item) => item.group)).toEqual(expect.arrayContaining(["on-this-computer", "can-leave", "kept-for", "never-sent"]));
    expect(summary.counts.local + summary.counts.leaves + summary.counts.optional).toBe(summary.items.length);
    expect(summary.counts.leaves).toBeGreaterThan(0);
    expect(summary.counts.optional).toBeGreaterThan(0);
    const byId = keyed(summary);
    expect(byId["local.records"]!.params).toEqual({ count: 42 });
    expect(byId["local.chats"]!.params).toEqual({ count: 7, messages: 31 });
    expect(byId["local.database.size"]!.params).toEqual({ megabytes: 12 });
    expect(byId["local.database.plain"]!.key).toBe("local.database.not-encrypted-private");
    expect(byId["backups"]!.key).toBe("local.backups.none");
    expect(byId["can-leave.provider.claude"]).toMatchObject({ tag: "leaves", params: { used: 12 } });
    expect(byId["can-leave.provider.codex"]).toBeUndefined();
    expect(byId["can-leave.ollama"]).toMatchObject({ tag: "local", key: "leaves.ollama.local" });
    expect(byId["can-leave.mcp"]).toMatchObject({ tag: "optional", params: { servers: 1, remote: 1, ask: 2, free: 0 } });
    expect(byId["can-leave.mcp"]!.setting).toBeUndefined();
    expect(byId["can-leave.mcp-server"]).toMatchObject({ tag: "leaves", key: "leaves.mcp-server.on", setting: "connections.mcpServerEnabled" });
    expect(byId["can-leave.messenger.telegram"]!.tag).toBe("leaves");
    expect(byId["can-leave.web-search"]).toMatchObject({ tag: "leaves", key: "leaves.web-search.on" });
    expect(byId["can-leave.gate"]).toMatchObject({ key: "leaves.gate.standard", setting: "privacy.gateStrictness" });
    expect(byId["kept.captures"]).toMatchObject({ key: "kept.captures.forever", setting: "advanced.dataRetentionDays" });
    expect(byId["kept.versions"]).toMatchObject({ key: "kept.versions.forever", setting: "advanced.versionRetentionDays", screen: "memory" });
    expect(byId["kept.requests"]).toMatchObject({ key: "kept.requests.days", params: { days: 30 }, setting: "privacy.sentRetentionDays" });
    expect(byId["kept.exact-words"]).toMatchObject({ key: "kept.exact-words.off", setting: "privacy.keepSentText" });
    expect(byId["never.telemetry"]!.tag).toBe("local");
  });

  it("says that the sound of voice input can leave only while that is allowed", () => {
    expect(keyed(buildPrivacySummary(input()))["can-leave.voice"]).toBeUndefined();
    const on = keyed(buildPrivacySummary(input({ settings: withSettings((s) => { s.general.voiceElsewhere = true; }) })))["can-leave.voice"]!;
    expect(on).toMatchObject({ group: "can-leave", tag: "leaves", setting: "general.voiceElsewhere" });
    expect(privacySummaryLine(on, "en")).toContain("such as Apple or Google");
  });

  it("says what a model gets from Quick write, only while that is on", () => {
    expect(keyed(buildPrivacySummary(input()))["can-leave.quick-write"]).toBeUndefined();
    const on = keyed(buildPrivacySummary(input({ settings: withSettings((s) => { s.general.quickWrite = true; }) })))["can-leave.quick-write"]!;
    expect(on).toMatchObject({ group: "can-leave", tag: "optional", setting: "general.quickWrite" });
    expect(privacySummaryLine(on, "en")).toContain("Dictation alone goes to no model");
  });

  it("shows a changed setting without a restart", () => {
    const settings = withSettings((s) => {
      s.advanced.dataRetentionDays = 14;
      s.advanced.soundRetentionDays = 7;
      s.advanced.trashRetentionDays = 90;
      s.advanced.versionRetentionDays = 21;
      s.privacy.sentRetentionDays = 0;
      s.privacy.keepSentText = true;
      s.privacy.gateStrictness = "strict";
      s.advanced.backupDir = "/chosen/backups";
      s.advanced.backupsKept = 5;
      s.models.routingMode = "quota";
      s.connections.mcpServerEnabled = false;
    });
    const a = buildPrivacySummary(input({ settings }));
    const b = buildPrivacySummary(input({ settings: withSettings((s) => { s.privacy.sentRetentionDays = 7; s.privacy.keepSentText = false; }) }));
    const one = keyed(a);
    expect(one["kept.captures"]).toMatchObject({ key: "kept.captures.days", params: { days: 14 } });
    expect(one["kept.sound"]).toMatchObject({ key: "kept.sound.days", params: { days: 7 } });
    expect(one["kept.trash"]).toMatchObject({ key: "kept.trash.days-captures", params: { days: 90, captureDays: 14 } });
    expect(one["kept.versions"]).toMatchObject({ key: "kept.versions.days", params: { days: 21 } });
    expect(one["kept.requests"]!.key).toBe("kept.requests.forever");
    expect(one["kept.exact-words"]!.key).toBe("kept.exact-words.on");
    expect(one["can-leave.gate"]!.key).toBe("leaves.gate.strict");
    expect(one["backups"]).toMatchObject({ key: "backups.this-computer.not-encrypted", params: { kept: 5 }, group: "on-this-computer", tag: "local" });
    expect(one["can-leave.routing"]!.key).toBe("leaves.routing.quota");
    expect(one["can-leave.mcp-server"]).toMatchObject({ key: "leaves.mcp-server.off", tag: "local" });
    expect(keyed(b)["kept.requests"]).toMatchObject({ key: "kept.requests.days", params: { days: 7 } });
    expect(keyed(b)["kept.exact-words"]!.key).toBe("kept.exact-words.off");
    expect(privacySummaryMarkdown(a, "en")).toContain("Captures older than 14 days are removed by the Nightly Memory Maintenance job when it runs and succeeds");
    expect(privacySummaryMarkdown(b, "en")).toContain("The list of what was sent: entries older than 7 days are removed when the list is opened, when Solum starts, and when settings are saved.");
  });

  it("states that scheduled retention is conditional on the job running and succeeding, and can keep protected items", () => {
    const settings = withSettings((s) => {
      s.advanced.dataRetentionDays = 14;
      s.advanced.soundRetentionDays = 7;
      s.advanced.trashRetentionDays = 90;
      s.privacy.sentRetentionDays = 30;
    });
    const byId = keyed(buildPrivacySummary(input({ settings })));
    const line = (id: string, locale: PrivacyLocale = "en") => privacySummaryLine(byId[id]!, locale);
    expect(line("kept.captures")).toContain("Nightly Memory Maintenance job when it runs and succeeds");
    expect(line("kept.captures")).toContain("the scheduler and that job must be on");
    expect(line("kept.captures")).toContain("or when you remove them yourself in Settings");
    expect(line("kept.captures")).toContain("Bookmarked or in-use captures are kept");
    expect(line("kept.captures")).toContain("files that cannot be removed stay");
    expect(line("kept.sound")).toContain("Nightly Memory Maintenance job when it runs and succeeds");
    expect(line("kept.sound")).toContain("Their text stays");
    expect(line("kept.sound")).toContain("recordings without a transcript are kept");
    expect(line("kept.trash")).toContain("Nightly Memory Maintenance job when it runs and succeeds");
    expect(line("kept.trash")).toContain("or when you empty them yourself");
    // Captures in the trash have their own retention, counted from when they were captured.
    expect(byId["kept.trash"]).toMatchObject({ key: "kept.trash.days-captures", params: { days: 90, captureDays: 14 } });
    expect(line("kept.trash")).toContain("Captures in the trash are also removed once they are older than 14 days, counted from when they were captured");
    expect(line("kept.trash")).toContain("bookmarked or in-use ones stay until the trash time ends");
    // The sent list is not on a timer; it is trimmed when it is looked at.
    expect(line("kept.requests")).toContain("when the list is opened");
    expect(line("kept.requests")).toContain("when Solum starts");
    expect(line("kept.requests")).toContain("when settings are saved");
    for (const locale of LANGUAGES) {
      for (const id of ["kept.captures", "kept.sound", "kept.trash"]) {
        expect(line(id, locale), `${id} ${locale}`).not.toMatch(/removed after|삭제됩니다\.$|削除されます。$/);
      }
    }
    // With the scheduler paused the same setting still produces the conditional sentence, never a promise: nothing is
    // removed merely because the scheduler is on, only when the job actually runs.
    const paused = keyed(buildPrivacySummary(input({ settings: withSettings((s) => { s.scheduler.enabled = false; s.advanced.dataRetentionDays = 14; }) })));
    expect(privacySummaryLine(paused["kept.captures"]!, "en")).toContain("when it runs and succeeds");
    expect(privacySummaryLine(paused["kept.captures"]!, "en")).not.toMatch(/while the scheduler is on\./);
  });

  it("keeps capture retention of the trash separate from the trash setting, also when the trash is kept forever", () => {
    // Trash kept forever, captures kept 14 days: captures in the trash still leave after 14 days.
    const foreverTrash = withSettings((s) => { s.advanced.trashRetentionDays = 0; s.advanced.dataRetentionDays = 14; s.advanced.soundRetentionDays = 0; s.privacy.sentRetentionDays = 30; });
    const a = keyed(buildPrivacySummary(input({ settings: foreverTrash })));
    expect(a["kept.trash"]).toMatchObject({ id: "kept.trash", group: "kept-for", tag: "local", key: "kept.trash.forever-captures", params: { days: 14 }, setting: "advanced.trashRetentionDays" });
    expect(privacySummaryLine(a["kept.trash"]!, "en")).toContain("kept in the trash until you delete them for good, except captures older than 14 days");
    expect(privacySummaryLine(a["kept.trash"]!, "en")).toContain("Nightly Memory Maintenance job removes from the trash when it runs and succeeds");
    expect(privacySummaryLine(a["kept.trash"]!, "en")).toContain("bookmarked or in-use captures stay");
    expect(privacySummaryLine(a["kept.trash"]!, "ko")).toContain("북마크되었거나 사용 중인 캡처는 남습니다");
    expect(privacySummaryLine(a["kept.trash"]!, "ja")).toContain("ブックマーク済みまたは使用中のキャプチャは残ります");
    expect(privacySummaryLine(a["kept.trash"]!, "ko")).toContain("14일이 지난 캡처");
    expect(privacySummaryLine(a["kept.trash"]!, "ja")).toContain("14 日を過ぎたキャプチャ");

    // Both kept forever: the plain sentence, no capture exception.
    const b = keyed(buildPrivacySummary(input({ settings: withSettings((s) => { s.advanced.trashRetentionDays = 0; s.advanced.dataRetentionDays = 0; }) })));
    expect(b["kept.trash"]).toMatchObject({ key: "kept.trash.forever" });
    expect(b["kept.trash"]!.params).toBeUndefined();
    expect(privacySummaryLine(b["kept.trash"]!, "en")).toBe("Deleted records: kept in the trash until you delete them for good.");

    // Trash kept 30 days, captures kept forever: the trash setting alone decides.
    const c = keyed(buildPrivacySummary(input({ settings: withSettings((s) => { s.advanced.trashRetentionDays = 30; s.advanced.dataRetentionDays = 0; }) })));
    expect(c["kept.trash"]).toMatchObject({ key: "kept.trash.days", params: { days: 30 } });
    expect(privacySummaryLine(c["kept.trash"]!, "en")).toBe("Deleted records are removed from the trash for good after 30 days in the trash by the Nightly Memory Maintenance job when it runs and succeeds (the scheduler and that job must be on), or when you empty them yourself.");
    expect(privacySummaryLine(c["kept.trash"]!, "en")).not.toContain("Captures in the trash");
  });

  it("does not call a backup Local unless its folder was checked on this computer, and says it keeps earlier copies", () => {
    const settings = withSettings((s) => { s.advanced.backupDir = "/chosen/backups"; s.advanced.backupsKept = 4; });
    const here = keyed(buildPrivacySummary(input({ settings, backups: { encrypted: false, folder: "this-computer" } })));
    expect(here["backups"]).toMatchObject({ group: "on-this-computer", tag: "local", key: "backups.this-computer.not-encrypted", params: { kept: 4 } });
    expect(privacySummaryLine(here["backups"]!, "en")).toContain("which is on this computer");
    expect(privacySummaryLine(here["backups"]!, "en")).toContain("is a copy of the database (including the list of what was sent and any exact request words kept then), the files in uploads and recordings that it lists and the memory folders in the workspace");
    expect(privacySummaryLine(here["backups"]!, "en")).toContain("What you delete later stays in older backups, and retention does not delete them");

    const folders: (PrivacySummaryInput["backups"]["folder"])[] = ["elsewhere", "unknown", undefined, "/Users/Alice/Backups" as PrivacySummaryInput["backups"]["folder"]];
    for (const folder of folders) {
      const away = keyed(buildPrivacySummary(input({ settings, backups: { encrypted: false, folder } })));
      expect(away["backups"], String(folder)).toMatchObject({ group: "can-leave", tag: "leaves", key: "backups.elsewhere.not-encrypted" });
      expect(privacySummaryLine(away["backups"]!, "en")).toContain("can be outside this computer");
      expect(privacySummaryLine(away["backups"]!, "en")).not.toContain("which is on this computer");
      expect(privacySummaryLine(away["backups"]!, "en")).toContain("retention does not delete them");
    }
    const encryptedAway = keyed(buildPrivacySummary(input({ settings, backups: { encrypted: true, folder: "elsewhere" } })));
    expect(encryptedAway["backups"]).toMatchObject({ key: "backups.elsewhere.encrypted", tag: "leaves" });
    expect(privacySummaryLine(encryptedAway["backups"]!, "en")).toContain("New backups are encrypted with the passphrase you set");

    // With no folder chosen nothing is made, wherever the caller says a folder would be.
    const none = keyed(buildPrivacySummary(input({ backups: { encrypted: false, folder: "elsewhere" } })));
    expect(none["backups"]).toMatchObject({ group: "on-this-computer", tag: "local", key: "local.backups.none" });
    const md = privacySummaryMarkdown(buildPrivacySummary(input({ settings, backups: { encrypted: false, folder: "elsewhere" } })), "en");
    expect(md).toContain("## Can leave this computer when you ask a model or a tool, or to a backup folder you chose");
    expect(md).toContain("- **Leaves** — Backups go to the folder you chose in Settings");
  });

  it("describes backup encryption as applying to new backups only, and the kept number as an up-to target", () => {
    const settings = withSettings((s) => { s.advanced.backupDir = "/chosen/backups"; s.advanced.backupsKept = 5; });
    const plain = keyed(buildPrivacySummary(input({ settings, backups: { encrypted: false, folder: "this-computer" } })));
    const plainText = privacySummaryLine(plain["backups"]!, "en");
    // Not "They are not encrypted" as a blanket about every backup: older encrypted ones stay encrypted.
    expect(plainText).toContain("New backups are not encrypted");
    expect(plainText).not.toMatch(/\. They are not encrypted/);
    expect(plainText).toContain("backups made while encryption was on stay encrypted with the passphrase set then");

    const on = keyed(buildPrivacySummary(input({ settings, backups: { encrypted: true, folder: "this-computer" } })));
    const onText = privacySummaryLine(on["backups"]!, "en");
    expect(onText).toContain("New backups are encrypted with the passphrase you set");
    expect(onText).toContain("each encrypted backup needs the passphrase it was made with");
    expect(onText).toContain("backups made before you turned encryption on are not encrypted");
    expect(onText).not.toMatch(/\. They are encrypted\./);

    for (const item of [plain["backups"]!, on["backups"]!]) {
      for (const locale of LANGUAGES) {
        const line = privacySummaryLine(item, locale);
        expect(line, `${item.key} ${locale}`).toContain("5");
      }
    }
    // Configured target, not a verified ceiling: removal only after the scheduled backup job succeeds, and
    // damaged, the newest complete and the user's own backups stay, so there can be fewer than the number set.
    expect(plainText).toContain("The setting asks for 5 scheduled backups of this workspace to keep");
    expect(plainText).toContain("older scheduled ones beyond that number are removed only when the scheduled backup job runs and succeeds");
    expect(plainText).toContain("damaged backups, the newest complete one and ones you make yourself stay, so the number kept can be fewer or more than 5");
    expect(plainText).not.toContain("Up to 5 scheduled backups");
    expect(privacySummaryLine(plain["backups"]!, "ko")).toContain("설정은 이 작업 공간의 예약 백업을 5개 보관하도록 정한 것입니다");
    expect(privacySummaryLine(plain["backups"]!, "ko")).toContain("실제 보관 수는 5개보다 적거나 많을 수 있습니다");
    expect(privacySummaryLine(on["backups"]!, "ja")).toContain("予約バックアップを 5 件保持するための指定です");
    expect(privacySummaryLine(on["backups"]!, "ja")).toContain("実際に保持される数は 5 件より少なくも多くもなり得ます");
    // What a backup copies, and what it can leave out: missing files, links, memory folders outside the workspace.
    expect(plainText).toContain("files missing on disk or that are links, and memory folders outside the workspace, are left out, and a backup says when it is not complete");
    expect(onText).toContain("files missing on disk or that are links, and memory folders outside the workspace, are left out");
    expect(privacySummaryLine(plain["backups"]!, "ko")).toContain("디스크에 없거나 링크인 파일과 작업 공간 밖의 메모리 폴더는 빠지며");
    expect(privacySummaryLine(on["backups"]!, "ja")).toContain("ディスクにないファイルやリンク、ワークスペース外のメモリフォルダーは含まれず");
    // Encryption wording is about new backups in every language too.
    expect(privacySummaryLine(plain["backups"]!, "ko")).toContain("새 백업은 암호화되지 않고");
    expect(privacySummaryLine(on["backups"]!, "ja")).toContain("新しいバックアップは設定したパスフレーズで暗号化されます");
  });

  it("stops saying the sent list is sent nowhere or kept nowhere when a backup folder can leave this computer", () => {
    const settings = withSettings((s) => { s.advanced.backupDir = "/chosen/backups"; });
    // No folder or a folder on this computer: the sent list stays in One DB and in local backups only.
    const local = keyed(buildPrivacySummary(input()));
    expect(local["never.request-list"]).toMatchObject({ group: "never-sent", tag: "local", key: "never.request-list" });
    expect(privacySummaryLine(local["never.request-list"]!, "en")).toContain("copied into every backup");
    // Even now that the folder is local or gone, copies made earlier can still sit at a previous or synced place.
    expect(privacySummaryLine(local["never.request-list"]!, "en")).toContain("Copies made earlier can still be at a backup folder you used before or in a synced copy");
    expect(privacySummaryLine(local["never.request-list"]!, "ko")).toContain("이전에 복사된 것은 예전에 고른 백업 폴더나 동기화된 사본에 남아 있을 수 있습니다");
    const here = keyed(buildPrivacySummary(input({ settings, backups: { encrypted: false, folder: "this-computer" } })));
    expect(here["never.request-list"]).toMatchObject({ group: "never-sent", tag: "local" });
    // Folder elsewhere or not known: backups copy the database there, so the list can leave this computer.
    for (const folder of ["elsewhere", "unknown", undefined] as const) {
      const away = keyed(buildPrivacySummary(input({ settings, backups: { encrypted: false, folder } })));
      expect(away["never.request-list"], String(folder)).toMatchObject({ group: "can-leave", tag: "leaves", key: "leaves.request-list" });
      expect(privacySummaryLine(away["never.request-list"]!, "en")).toContain("every backup copies it into the folder you chose, which can be outside this computer, and copies made earlier can still be at a folder you used before");
      expect(privacySummaryLine(away["never.request-list"]!, "en")).not.toContain("stays in One DB and is sent nowhere");
      expect(privacySummaryLine(away["never.request-list"]!, "ko")).toContain("모든 백업에 복사되어");
      expect(privacySummaryLine(away["never.request-list"]!, "ja")).toContain("すべてのバックアップにコピーされて");
    }
    // Exact words: kept is copied to backups; not kept is not kept in One DB, and old backups can still hold it.
    const wordsOn = keyed(buildPrivacySummary(input({ settings: withSettings((s) => { s.privacy.keepSentText = true; }) })));
    expect(privacySummaryLine(wordsOn["kept.exact-words"]!, "en")).toContain("backups keep them too");
    expect(privacySummaryLine(local["kept.exact-words"]!, "en")).toContain("not kept in One DB");
    expect(privacySummaryLine(local["kept.exact-words"]!, "en")).toContain("older backups can still hold them");
    expect(privacySummaryLine(local["kept.exact-words"]!, "en")).not.toBe("Exact words of requests: not kept.");
  });

  it("treats the cloud-agent inbox as unknown unless the caller says open or closed, and shows it as Optional when unknown", () => {
    // Absent or a stray value: the caller has not checked it, so it is not reported as closed.
    for (const inbox of [undefined, { open: "yes" as unknown as boolean }, { open: 1 as unknown as boolean }]) {
      const unknown = keyed(buildPrivacySummary(input({ inbox })));
      expect(unknown["can-leave.inbox"], String(inbox?.open)).toMatchObject({ group: "can-leave", tag: "optional", key: "leaves.inbox.unknown", screen: "connections" });
      expect(unknown["can-leave.inbox"]!.setting).toBeUndefined();
      const line = privacySummaryLine(unknown["can-leave.inbox"]!, "en");
      expect(line).toContain("was not checked here");
      expect(line).toContain("If it is open, a task you leave there goes through your tunnel to that agent");
      expect(line).toContain("Check Connections to see whether it is open");
      expect(line).not.toContain("is closed");
    }
    const unknown = keyed(buildPrivacySummary(input()));
    expect(privacySummaryLine(unknown["can-leave.inbox"]!, "ko")).toContain("여기서 확인하지 않았습니다");
    expect(privacySummaryLine(unknown["can-leave.inbox"]!, "ja")).toContain("ここでは確認していません");

    // Explicit false: closed, Local.
    const closed = keyed(buildPrivacySummary(input({ inbox: { open: false } })));
    expect(closed["can-leave.inbox"]).toMatchObject({ group: "can-leave", tag: "local", key: "leaves.inbox.closed", screen: "connections" });
    expect(privacySummaryLine(closed["can-leave.inbox"]!, "en")).toBe("The inbox for cloud agents is closed: no task goes out through it.");

    // Explicit true: open, Leaves, a task leaves through the tunnel and is recorded in the sent list.
    const open = keyed(buildPrivacySummary(input({ inbox: { open: true } })));
    expect(open["can-leave.inbox"]).toMatchObject({ group: "can-leave", tag: "leaves", key: "leaves.inbox.open", screen: "connections" });
    expect(open["can-leave.inbox"]!.setting).toBeUndefined();
    const line = privacySummaryLine(open["can-leave.inbox"]!, "en");
    expect(line).toContain("The inbox for cloud agents is open");
    expect(line).toContain("goes through your tunnel to that agent");
    expect(line).toContain("what you write in a task leaves this computer");
    expect(line).toContain("recorded in the list of what was sent");
    expect(privacySummaryLine(open["can-leave.inbox"]!, "ko")).toContain("클라우드 에이전트 작업함이 열려 있습니다");
    expect(privacySummaryLine(open["can-leave.inbox"]!, "ja")).toContain("クラウドエージェント用の受信箱が開いています");
    expect(privacySummaryMarkdown(buildPrivacySummary(input({ inbox: { open: true } })), "en")).toContain("- **Leaves** — The inbox for cloud agents is open");
    expect(privacySummaryMarkdown(buildPrivacySummary(input()), "en")).toContain("- **Optional** — The inbox for cloud agents (such as Pickle or Muse) was not checked here");
  });

  it("keeps the inbound MCP server and the outgoing MCP tool servers apart", () => {
    const on = keyed(buildPrivacySummary(input()));
    expect(on["can-leave.mcp-server"]).toMatchObject({ key: "leaves.mcp-server.on", setting: "connections.mcpServerEnabled", screen: "connections", tag: "leaves" });
    expect(privacySummaryLine(on["can-leave.mcp-server"]!, "en")).toContain("agent programs that can reach it on this computer");
    expect(on["can-leave.mcp"]).toMatchObject({ key: "leaves.mcp.some", tag: "optional", screen: "connections", params: { servers: 1, programs: 0, remote: 1, ask: 2, free: 0 } });
    expect(on["can-leave.mcp"]!.setting).toBeUndefined();
    expect(privacySummaryLine(on["can-leave.mcp"]!, "en")).toContain("MCP tool servers that Solum may call");

    // The server switch alone changes only the inbound line.
    const serverOff = keyed(buildPrivacySummary(input({
      settings: withSettings((s) => { s.connections.mcpServerEnabled = false; }),
      mcp: { servers: { enabled: 1, programs: 0, remoteAddresses: 1, toolsAsk: 2, toolsFree: 0 } },
    })));
    expect(serverOff["can-leave.mcp-server"]).toMatchObject({ key: "leaves.mcp-server.off", tag: "local" });
    expect(serverOff["can-leave.mcp"]).toMatchObject({ key: "leaves.mcp.some", params: { servers: 1, remote: 1 } });

    // No outgoing tool servers while the server is on: the inbound line stays on.
    const none = keyed(buildPrivacySummary(input({ mcp: { servers: { enabled: 0, programs: 0, remoteAddresses: 0, toolsAsk: 0, toolsFree: 0 } } })));
    expect(none["can-leave.mcp-server"]!.key).toBe("leaves.mcp-server.on");
    expect(none["can-leave.mcp"]).toMatchObject({ key: "leaves.mcp.none", tag: "local" });
    expect(none["can-leave.mcp"]!.setting).toBeUndefined();

    // A tool server whose tools may run without asking is not "optional" any more.
    const free = keyed(buildPrivacySummary(input({
      settings: withSettings((s) => { s.connections.mcpServerEnabled = false; }),
      mcp: { servers: { enabled: 2, programs: 1, remoteAddresses: 1, toolsAsk: 1, toolsFree: 3 } },
    })));
    expect(free["can-leave.mcp"]).toMatchObject({ key: "leaves.mcp.some", tag: "leaves", params: { servers: 2, programs: 1, remote: 1, ask: 1, free: 3 } });
    expect(free["can-leave.mcp-server"]!.key).toBe("leaves.mcp-server.off");
    for (const item of [...Object.values(on), ...Object.values(none), ...Object.values(free)]) {
      if (item.id === "can-leave.mcp") expect(item.setting).toBeUndefined();
    }
    const md = privacySummaryMarkdown(buildPrivacySummary(input()), "en");
    expect(md).toContain("Solum's own MCP server is on:");
    expect(md).toContain("MCP tool servers that Solum may call: 1 switched on");
  });

  it("says once what a model elsewhere gets, and of each program only with what it answers and how often it was asked", () => {
    const byId = keyed(buildPrivacySummary(input())), gets = byId["can-leave.model-gets"]!;
    expect(privacySummaryLine(gets, "en")).toBe("A model that answers elsewhere gets your message, what was said before in that chat, what fits from your memory, files and records, your rules, and what your tools answer.");
    expect(privacySummaryLine(gets, "ko")).toContain("메시지, 그 채팅의 이전 대화, 메모리·파일·기록 중 관련된 내용, 내 규칙, 도구의 응답");
    expect(privacySummaryLine(gets, "ja")).toContain("メモリ・ファイル・レコードのうち関係する部分");
    expect(privacySummaryLine(byId["can-leave.provider.claude"]!, "en")).toBe("Claude Code answers with the account that it is signed in with. Requests in the last 30 days: 12.");
    expect(privacySummaryLine(byId["can-leave.provider.claude"]!, "ko")).toBe("Claude Code는 로그인해 둔 계정으로 답합니다. 최근 30일 요청: 12회.");
  });

  it("says who gets a message in Home and whether the web is searched, as the settings are", () => {
    const says = (patch: (settings: SolumSettings) => void, ollama: PrivacySummaryInput["models"]["ollama"] = "this-computer") => {
      const byId = keyed(buildPrivacySummary(input({ settings: withSettings(patch), models: { providers: [{ id: "claude", available: true, usedLast30Days: 1 }], ollama } })));
      const { key, tag, setting } = byId["can-leave.routing"]!, web = byId["can-leave.web-search"]!;
      expect([web.setting, web.tag]).toEqual(["privacy.homeWebSearch", web.key.endsWith(".on") ? "leaves" : "optional"]);
      return [key.replace("leaves.routing.", ""), tag, setting, web.key.replace("leaves.web-search.", "web "), ...(byId["can-leave.model-gets"] ? ["gets"] : [])];
    };
    expect(says(() => {})).toEqual(["here", "optional", "models.defaultProvider", "web on", "gets"]);
    expect(says((s) => { s.models.defaultProvider = "claude"; })).toEqual(["manual", "leaves", "models.defaultProvider", "web on", "gets"]);
    expect(says((s) => { s.models.routingMode = "quota"; })).toEqual(["quota", "leaves", "models.routingMode", "web on", "gets"]);
    expect(says((s) => { s.privacy.homeWebSearch = false; })).toEqual(["here", "optional", "models.defaultProvider", "web off", "gets"]);
    // A model in Ollama answers here only while that Ollama runs here.
    for (const [ollama, key] of [["this-computer", "here"], ["another-computer", "manual"], ["ollama-cloud", "manual"]] as const) expect(says((s) => { s.models.defaultProvider = "ollama/one"; }, ollama)[0]).toBe(key);
    // Kept to this computer, nobody else is asked and nothing is searched, whatever else is set.
    expect(says((s) => { s.privacy.homeLocalOnly = true; s.models.defaultProvider = "claude"; })).toEqual(["local-only", "local", "privacy.homeLocalOnly", "web off"]);
    expect(says((s) => { s.privacy.privateMode = true; s.privacy.privateLocalOnly = true; s.models.routingMode = "quota"; })).toEqual(["local-only", "local", "privacy.privateLocalOnly", "web off"]);
    expect(says((s) => { s.privacy.privateLocalOnly = true; s.models.routingMode = "quota"; })[0]).toBe("quota");
  });

  it("never puts a path, title, name or keyword into the summary or its Markdown", () => {
    const secrets = [
      "/Users/Alice/Private/Backups", "Acme Private Bank", "Secret Chat App", "my-private-illness", "Tatiana Secret Model",
      "Alice's Private CLI", "private-messenger-id", "/Users/Alice/SecretWorkspace", "Board Acquisition Notes", "Message text of a chat",
    ];
    const settings = withSettings((s) => {
      s.advanced.backupDir = secrets[0]!;
      s.privacy.excludeApps = [secrets[1]!];
      s.privacy.excludeNotificationApps = [secrets[2]!];
      s.privacy.excludeNotificationKeywords = [secrets[3]!];
      s.memory.embeddingModel = secrets[4]!;
      s.general.defaultLandingView = "Home";
    });
    const summary = buildPrivacySummary(input({
      settings,
      database: { bytes: 1_048_576, encrypted: false, filePermissionsPrivate: false },
      backups: { encrypted: false, folder: "elsewhere" },
      models: {
        providers: [
          { id: "claude", available: true, usedLast30Days: 3 },
          { id: secrets[5]!, available: true, usedLast30Days: 99 },
        ],
        ollama: secrets[4] as unknown as PrivacySummaryInput["models"]["ollama"],
      },
      messengers: [{ id: "telegram", enabled: true }, { id: secrets[6]!, enabled: true }],
      counts: { records: NaN, chats: -4, chatMessages: Infinity, memoryPages: 88, captures: 120, meetings: 3, attachments: 9, trash: 2 },
      appVersion: "../../etc/passwd",
    }));
    // A broken count becomes 0 and a strange version falls back, rather than reaching the text.
    expect(summary.items.find((item) => item.id === "local.records")!.params).toEqual({ count: 0 });
    expect(summary.items.find((item) => item.id === "local.chats")!.params).toEqual({ count: 0, messages: 0 });
    expect(summary.appVersion).toBe("0.0.0");
    expect(summary.items.some((item) => item.id.startsWith("can-leave.provider.") && !["can-leave.provider.claude", "can-leave.provider.codex", "can-leave.provider.grok", "can-leave.provider.agy", "can-leave.provider.cursor-agent", "can-leave.provider.opencode"].includes(item.id))).toBe(false);
    for (const locale of LANGUAGES) {
      const markdown = privacySummaryMarkdown(summary, locale);
      const whole = [markdown, ...summary.items.map((item) => privacySummaryLine(item, locale))].join("\n");
      for (const secret of secrets) expect(whole, `${locale}: ${secret}`).not.toContain(secret);
      expect(whole).not.toContain("Alice");
      expect(whole).not.toContain("/Users/");
      expect(whole).not.toContain("passwd");
      expect(whole).not.toMatch(/https?:\/\//);
    }
    // The live items carry no free-text field that could hold user data.
    for (const item of summary.items) {
      for (const value of Object.values(item.params ?? {})) expect(typeof value).toBe("number");
      if (item.setting !== undefined) expect(item.setting).toMatch(/^[a-z]+\.[A-Za-z]+$/);
    }
  });

  it("writes a dated Markdown file with the app version and only fixed labels, counts and switches", () => {
    const summary = buildPrivacySummary(input());
    const md = privacySummaryMarkdown(summary, "en");
    expect(md.startsWith("# Privacy at a glance\n\nSolum 0.1.0, 2026-12-29\n")).toBe(true);
    for (const heading of ["## On this computer", "## Can leave this computer when you ask a model or a tool, or to a backup folder you chose", "## Kept for", "## Never sent by Solum"]) expect(md).toContain(heading);
    expect(md).toContain("- **Leaves** — Claude Code answers with the account that it is signed in with. Requests in the last 30 days: 12.");
    expect(md).toContain("- **Leaves** — Claude Code and Codex search the web by themselves");
    expect(md).toContain("- **Local** — One DB database: 12 MB");
    expect(md).toContain("(setting: privacy.sentRetentionDays)");
    expect(md).toContain("The list of what was sent: entries older than 30 days are removed");
    expect(md).toContain("Solum sends no telemetry and no usage reports.");
    // The Korean and Japanese files say the same thing in those languages.
    expect(privacySummaryMarkdown(summary, "ko")).toContain("# 한눈에 보는 프라이버시");
    expect(privacySummaryMarkdown(summary, "ja")).toContain("# プライバシー概要");
    expect(privacySummaryMarkdown(summary, "ko")).toContain("One DB 기록: 42개");
    expect(privacySummaryMarkdown(summary, "ja")).toContain("One DB のレコード: 42 件");
  });

  it("handles a workspace with nothing switched on and an encrypted database", () => {
    const summary = buildPrivacySummary(input({
      database: { bytes: 0, encrypted: true, filePermissionsPrivate: true },
      backups: { encrypted: true, folder: "this-computer" },
      settings: withSettings((s) => { s.advanced.backupDir = "/backups"; s.connections.mcpServerEnabled = false; }),
      models: { providers: [{ id: "claude", available: false, usedLast30Days: 0 }], ollama: "absent" },
      mcp: { servers: { enabled: 0, programs: 0, remoteAddresses: 0, toolsAsk: 0, toolsFree: 0 } },
      messengers: [{ id: "telegram", enabled: false }],
    }));
    const one = keyed(summary);
    expect(one["local.database.encrypted"]!.key).toBe("local.database.encrypted");
    expect(one["backups"]!.key).toBe("backups.this-computer.encrypted");
    expect(one["can-leave.mcp"]!.key).toBe("leaves.mcp.none");
    expect(one["can-leave.mcp-server"]).toMatchObject({ key: "leaves.mcp-server.off", tag: "local" });
    expect(one["can-leave.messengers"]!.key).toBe("leaves.messengers.none");
    for (const id of ["provider.claude", "ollama", "model-gets"]) expect(one[`can-leave.${id}`]).toBeUndefined();
    const md = privacySummaryMarkdown(summary, "en");
    expect(md).toContain("No MCP tool server is added and switched on.");
    expect(md).toContain("Solum's own MCP server is off");
    expect(md).toContain("No messenger is connected.");
  });

  it("uses the Korean glossary words in every summary text", () => {
    // Records are 기록 and notes are 메모 (docs/i18n.md); messenger 대화 and transcript 대화 content stay as they are.
    const wrong = Object.entries(PRIVACY_SUMMARY_TEXTS)
      .filter(([, text]) => /레코드|노트/.test(text.ko))
      .map(([key]) => key);
    expect(wrong).toEqual([]);
  });
});
