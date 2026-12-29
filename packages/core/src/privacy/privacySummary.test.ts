import { describe, expect, it } from "vitest";
import { DEFAULT_SOLUM_SETTINGS } from "../settings/settings.js";
import type { SolumSettings } from "../types.js";
import {
  buildPrivacySummary, privacySummaryLine, privacySummaryMarkdown, privacySummarySetting, PRIVACY_SUMMARY_TEXTS,
  type PrivacySummaryInput,
} from "./privacySummary.js";
import { LANGUAGES } from "../languages.js";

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
  it("has every fixed sentence in en, ko and ja, and every placeholder is filled", () => {
    for (const [key, texts] of Object.entries(PRIVACY_SUMMARY_TEXTS)) {
      for (const locale of LANGUAGES) {
        expect(texts[locale], `${key} ${locale}`).toBeTruthy();
      }
      // Both the same placeholders in every language, and only the fixed names that take a number (or the
      // header's version/date/setting). No sentence has a hole for a name, path, title or other text.
      const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort();
      const numeric = ["count", "messages", "megabytes", "used", "days", "kept", "apps", "notificationApps", "notificationKeywords", "servers", "programs", "remote", "ask", "free", "version", "date", "setting"];
      expect(holes(texts.en), key).toEqual(holes(texts.ko));
      expect(holes(texts.en), key).toEqual(holes(texts.ja));
      for (const name of holes(texts.en)) expect(numeric, `${key} {${name}}`).toContain(name);
    }
    const summary = buildPrivacySummary(input());
    for (const item of summary.items) {
      for (const locale of LANGUAGES) {
        const line = privacySummaryLine(item, locale);
        expect(line, `${item.id} ${locale}`).not.toMatch(/\{\w+\}/);
      }
    }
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
    expect(byId["can-leave.web-search"]!.tag).toBe("optional");
    expect(byId["can-leave.gate"]).toMatchObject({ key: "leaves.gate.standard", setting: "privacy.gateStrictness" });
    expect(byId["kept.captures"]).toMatchObject({ key: "kept.captures.forever", setting: "advanced.dataRetentionDays" });
    expect(byId["kept.requests"]).toMatchObject({ key: "kept.requests.days", params: { days: 30 }, setting: "privacy.sentRetentionDays" });
    expect(byId["kept.exact-words"]).toMatchObject({ key: "kept.exact-words.off", setting: "privacy.keepSentText" });
    expect(byId["never.telemetry"]!.tag).toBe("local");
  });

  it("shows a changed setting without a restart", () => {
    const settings = withSettings((s) => {
      s.advanced.dataRetentionDays = 14;
      s.advanced.soundRetentionDays = 7;
      s.advanced.trashRetentionDays = 90;
      s.privacy.sentRetentionDays = 0;
      s.privacy.keepSentText = true;
      s.privacy.gateStrictness = "strict";
      s.advanced.backupDir = "/chosen/backups";
      s.advanced.backupsKept = 5;
      s.models.routingMode = "auto";
      s.connections.mcpServerEnabled = false;
    });
    const a = buildPrivacySummary(input({ settings }));
    const b = buildPrivacySummary(input({ settings: withSettings((s) => { s.privacy.sentRetentionDays = 7; s.privacy.keepSentText = false; }) }));
    const one = keyed(a);
    expect(one["kept.captures"]).toMatchObject({ key: "kept.captures.days", params: { days: 14 } });
    expect(one["kept.sound"]).toMatchObject({ key: "kept.sound.days", params: { days: 7 } });
    expect(one["kept.trash"]).toMatchObject({ key: "kept.trash.days", params: { days: 90 } });
    expect(one["kept.requests"]!.key).toBe("kept.requests.forever");
    expect(one["kept.exact-words"]!.key).toBe("kept.exact-words.on");
    expect(one["can-leave.gate"]!.key).toBe("leaves.gate.strict");
    expect(one["backups"]).toMatchObject({ key: "backups.this-computer.not-encrypted", params: { kept: 5 }, group: "on-this-computer", tag: "local" });
    expect(one["can-leave.routing"]!.key).toBe("leaves.routing.auto");
    expect(one["can-leave.mcp-server"]).toMatchObject({ key: "leaves.mcp-server.off", tag: "local" });
    expect(keyed(b)["kept.requests"]).toMatchObject({ key: "kept.requests.days", params: { days: 7 } });
    expect(keyed(b)["kept.exact-words"]!.key).toBe("kept.exact-words.off");
    expect(privacySummaryMarkdown(a, "en")).toContain("Captures older than 14 days are removed by the nightly maintenance job while the scheduler is on.");
    expect(privacySummaryMarkdown(b, "en")).toContain("The list of what was sent: entries older than 7 days are removed when the list is opened, when Solum starts, and when settings are saved.");
  });

  it("states that scheduled retention is conditional and can keep protected items or leave files behind", () => {
    const settings = withSettings((s) => {
      s.advanced.dataRetentionDays = 14;
      s.advanced.soundRetentionDays = 7;
      s.advanced.trashRetentionDays = 90;
      s.privacy.sentRetentionDays = 30;
    });
    const byId = keyed(buildPrivacySummary(input({ settings })));
    const line = (id: string, locale: "en" | "ko" | "ja" = "en") => privacySummaryLine(byId[id]!, locale);
    expect(line("kept.captures")).toContain("nightly maintenance job while the scheduler is on");
    expect(line("kept.captures")).toContain("Bookmarked or in-use captures are kept");
    expect(line("kept.captures")).toContain("files that cannot be removed stay");
    expect(line("kept.sound")).toContain("while the scheduler is on");
    expect(line("kept.sound")).toContain("Their text stays");
    expect(line("kept.sound")).toContain("recordings without a transcript are kept");
    expect(line("kept.trash")).toContain("while the scheduler is on");
    expect(line("kept.trash")).toContain("Captures in the trash go by when they were captured");
    // The sent list is not on a timer; it is trimmed when it is looked at.
    expect(line("kept.requests")).toContain("when the list is opened");
    expect(line("kept.requests")).toContain("when Solum starts");
    expect(line("kept.requests")).toContain("when settings are saved");
    for (const locale of LANGUAGES) {
      for (const id of ["kept.captures", "kept.sound", "kept.trash"]) {
        expect(line(id, locale), `${id} ${locale}`).not.toMatch(/removed after|삭제됩니다\.$|削除されます。$/);
      }
    }
    // With the scheduler paused the same setting still produces the conditional sentence, never a promise.
    const paused = keyed(buildPrivacySummary(input({ settings: withSettings((s) => { s.scheduler.enabled = false; s.advanced.dataRetentionDays = 14; }) })));
    expect(privacySummaryLine(paused["kept.captures"]!, "en")).toContain("while the scheduler is on");
  });

  it("does not call a backup Local unless its folder was checked on this computer, and says it keeps earlier copies", () => {
    const settings = withSettings((s) => { s.advanced.backupDir = "/chosen/backups"; s.advanced.backupsKept = 4; });
    const here = keyed(buildPrivacySummary(input({ settings, backups: { encrypted: false, folder: "this-computer" } })));
    expect(here["backups"]).toMatchObject({ group: "on-this-computer", tag: "local", key: "backups.this-computer.not-encrypted", params: { kept: 4 } });
    expect(privacySummaryLine(here["backups"]!, "en")).toContain("which is on this computer");
    expect(privacySummaryLine(here["backups"]!, "en")).toContain("full copy of the database (including the list of what was sent)");
    expect(privacySummaryLine(here["backups"]!, "en")).toContain("what you delete later stays in older backups; retention does not delete them");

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
    expect(privacySummaryLine(encryptedAway["backups"]!, "en")).toContain("They are encrypted.");

    // With no folder chosen nothing is made, wherever the caller says a folder would be.
    const none = keyed(buildPrivacySummary(input({ backups: { encrypted: false, folder: "elsewhere" } })));
    expect(none["backups"]).toMatchObject({ group: "on-this-computer", tag: "local", key: "local.backups.none" });
    const md = privacySummaryMarkdown(buildPrivacySummary(input({ settings, backups: { encrypted: false, folder: "elsewhere" } })), "en");
    expect(md).toContain("## Can leave this computer when you ask a model or a tool, or to a backup folder you chose");
    expect(md).toContain("- **Leaves** — Backups go to the folder you chose in Settings");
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

  it("names the parts a provider receives: message, history, notes, attachment excerpts and rules", () => {
    const byId = keyed(buildPrivacySummary(input()));
    for (const id of ["can-leave.provider.claude"]) {
      for (const locale of LANGUAGES) {
        const line = privacySummaryLine(byId[id]!, locale);
        expect(line).not.toMatch(/matching records/);
      }
    }
    const en = privacySummaryLine(byId["can-leave.provider.claude"]!, "en");
    expect(en).toContain("your message");
    expect(en).toContain("earlier messages of that chat");
    expect(en).toContain("memory excerpts and attached file excerpts");
    expect(en).toContain("your standing rules");
    expect(en).toContain("search results when a web search is used");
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
    expect(summary.items.some((item) => item.id.startsWith("can-leave.provider.") && !["can-leave.provider.claude", "can-leave.provider.codex"].includes(item.id))).toBe(false);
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
    expect(md).toContain("- **Leaves** — Claude runs as a command");
    expect(md).toContain("Used 12 times in the last 30 days.");
    expect(md).toContain("- **Optional** — A web search leaves this computer.");
    expect(md).toContain("- **Local** — One DB database: 12 MB");
    expect(md).toContain("(setting: privacy.sentRetentionDays)");
    expect(md).toContain("The list of what was sent: entries older than 30 days are removed");
    expect(md).toContain("Solum has no telemetry and sends no usage reports.");
    // The Korean and Japanese files say the same thing in those languages.
    expect(privacySummaryMarkdown(summary, "ko")).toContain("# 한눈에 보는 프라이버시");
    expect(privacySummaryMarkdown(summary, "ja")).toContain("# プライバシー概要");
    expect(privacySummaryMarkdown(summary, "ko")).toContain("One DB 레코드: 42개");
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
    expect(one["can-leave.provider.claude"]).toBeUndefined();
    expect(one["can-leave.ollama"]).toBeUndefined();
    const md = privacySummaryMarkdown(summary, "en");
    expect(md).toContain("No MCP tool server is added and switched on.");
    expect(md).toContain("Solum's own MCP server is off");
    expect(md).toContain("No messenger is connected.");
  });
});
