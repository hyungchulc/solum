// The desktop app imports this file too, so nothing here may need Node at run time.
//
// A privacy summary for the workspace as it is now (issue #232), built from counts, switches and choices from
// fixed lists only — never from record titles, message text, paths, names, addresses or other user data. The
// live panel is drawn from these items; the Markdown is the same text as a dated file for an IT reviewer.

import type { Language } from "../languages.js";
import type { SolumSettings } from "../types.js";

export type PrivacyLocale = Language;

export type PrivacyGroup = "on-this-computer" | "can-leave" | "kept-for" | "never-sent";
/** `local` stays here; `leaves` can go to a destination the user set up; `optional` leaves only after an extra click in the moment. */
export type PrivacyTag = "local" | "leaves" | "optional";
/** The screen that shows the details and lets the user change the line. */
export type PrivacyScreen = "privacy" | "models" | "connections" | "memory" | "storage" | "whatLeaves";

/**
 * Fixed sentences of the summary, in every language of the app. Nothing from the user's workspace is ever put
 * into one: placeholders take whole numbers only (counts, sizes, days).
 */
export const PRIVACY_SUMMARY_TEXTS = {
  "summary.title": { en: "Privacy at a glance", ko: "한눈에 보는 프라이버시", ja: "プライバシー概要" },
  "summary.byline": { en: "Solum {version}, {date}", ko: "Solum {version}, {date}", ja: "Solum {version}、{date}" },
  "tag.local": { en: "Local", ko: "이 컴퓨터", ja: "ローカル" },
  "tag.leaves": { en: "Leaves", ko: "나감", ja: "送信" },
  "tag.optional": { en: "Optional", ko: "선택 시", ja: "任意" },
  "section.on-this-computer": { en: "On this computer", ko: "이 컴퓨터에 있는 것", ja: "このコンピューターにあるもの" },
  "section.can-leave": {
    en: "Can leave this computer only when you ask a model or a tool",
    ko: "모델이나 도구를 요청할 때만 이 컴퓨터를 나갈 수 있음",
    ja: "モデルやツールを頼んだときだけ外に出るもの",
  },
  "section.kept-for": { en: "Kept for", ko: "보관 기간", ja: "保存期間" },
  "section.never-sent": { en: "Never sent by Solum", ko: "Solum이 보내지 않는 것", ja: "Solum が送らないもの" },
  "line.setting": { en: "(setting: {setting})", ko: "(설정: {setting})", ja: "(設定: {setting})" },

  "local.workspace": {
    en: "Workspace: on this computer. This summary leaves the folder path out.",
    ko: "작업 공간: 이 컴퓨터에 있음. 이 요약에는 폴더 경로를 넣지 않습니다.",
    ja: "ワークスペース: このコンピューター上。この概要にはフォルダーのパスを含めません。",
  },
  "local.database.size": { en: "One DB database: {megabytes} MB", ko: "One DB 데이터베이스: {megabytes} MB", ja: "One DB データベース: {megabytes} MB" },
  "local.database.not-encrypted-private": {
    en: "The database is not encrypted. It is protected by file permissions only.",
    ko: "데이터베이스는 암호화되어 있지 않습니다. 파일 권한으로만 보호됩니다.",
    ja: "データベースは暗号化されていません。ファイルの権限だけで保護されています。",
  },
  "local.database.not-encrypted-shared": {
    en: "The database is not encrypted, and other accounts on this computer can read it.",
    ko: "데이터베이스는 암호화되어 있지 않고, 이 컴퓨터의 다른 계정도 읽을 수 있습니다.",
    ja: "データベースは暗号化されておらず、このコンピューターの他のアカウントも読めます。",
  },
  "local.database.encrypted": { en: "The database is encrypted.", ko: "데이터베이스는 암호화되어 있습니다.", ja: "データベースは暗号化されています。" },
  "local.records": { en: "Records in One DB: {count}", ko: "One DB 레코드: {count}개", ja: "One DB のレコード: {count} 件" },
  "local.chats": { en: "Chats: {count} ({messages} messages)", ko: "대화: {count}개(메시지 {messages}개)", ja: "チャット: {count} 件(メッセージ {messages} 件)" },
  "local.memory-pages": { en: "Memory pages: {count}", ko: "메모리 페이지: {count}개", ja: "メモリページ: {count} 件" },
  "local.captures": { en: "Captures: {count}", ko: "캡처: {count}개", ja: "キャプチャ: {count} 件" },
  "local.meetings": { en: "Meetings: {count}", ko: "회의: {count}개", ja: "会議: {count} 件" },
  "local.attachments": { en: "Attached files: {count}", ko: "첨부 파일: {count}개", ja: "添付ファイル: {count} 件" },
  "local.trash": { en: "Records in the trash: {count}", ko: "휴지통의 레코드: {count}개", ja: "ゴミ箱のレコード: {count} 件" },
  "local.backups.none": {
    en: "Backups: no folder is chosen, so Solum makes no backup.",
    ko: "백업: 폴더를 고르지 않아 Solum이 백업을 만들지 않습니다.",
    ja: "バックアップ: フォルダーが選ばれていないため、Solum はバックアップを作りません。",
  },
  "local.backups.not-encrypted": {
    en: "Backups go to the folder you chose in Settings ({kept} are kept). They are not encrypted; they are protected by file permissions.",
    ko: "백업은 설정에서 고른 폴더로 갑니다({kept}개 보관). 암호화되어 있지 않고 파일 권한으로만 보호됩니다.",
    ja: "バックアップは設定で選んだフォルダーに保存されます({kept} 件を保持)。暗号化されておらず、ファイルの権限だけで保護されています。",
  },
  "local.backups.encrypted": {
    en: "Backups go to the folder you chose in Settings ({kept} are kept). They are encrypted.",
    ko: "백업은 설정에서 고른 폴더로 갑니다({kept}개 보관). 암호화되어 있습니다.",
    ja: "バックアップは設定で選んだフォルダーに保存されます({kept} 件を保持)。暗号化されています。",
  },
  "local.exclusions": {
    en: "Left out before anything is kept: {apps} excluded apps, {notificationApps} excluded notification apps and {notificationKeywords} excluded notification keywords.",
    ko: "저장하기 전에 제외: 제외한 앱 {apps}개, 제외한 알림 앱 {notificationApps}개, 제외한 알림 키워드 {notificationKeywords}개.",
    ja: "保存する前に除外: 除外アプリ {apps} 件、除外通知アプリ {notificationApps} 件、除外通知キーワード {notificationKeywords} 件。",
  },

  "leaves.routing.manual": {
    en: "Models run only when you choose one in a chat or a job.",
    ko: "대화나 작업에서 모델을 직접 고를 때만 모델이 실행됩니다.",
    ja: "チャットやジョブでモデルを選んだときだけモデルが動きます。",
  },
  "leaves.routing.auto": {
    en: "Auto may pick a model for you. Tasks marked to stay on this computer still use Solum Local.",
    ko: "자동 선택은 모델을 대신 고를 수 있습니다. 이 컴퓨터에 머무르도록 표시한 작업은 계속 Solum Local을 씁니다.",
    ja: "自動選択はモデルを代わりに選ぶことがあります。このコンピューターに留まると指定した作業は Solum Local のままです。",
  },
  "leaves.provider.claude": {
    en: "Claude runs as a command with the account signed in on this computer. When you choose it, your message and matching records go to its provider. Used {used} times in the last 30 days.",
    ko: "Claude는 이 컴퓨터에 로그인된 계정으로 명령으로 실행됩니다. 고르면 메시지와 관련 레코드가 제공사로 갑니다. 최근 30일 동안 {used}회 사용했습니다.",
    ja: "Claude はこのコンピューターでログイン済みのアカウントのコマンドとして動きます。選ぶとメッセージと関連するレコードが提供元に送られます。過去 30 日間に {used} 回使いました。",
  },
  "leaves.provider.codex": {
    en: "Codex runs as a command with the account signed in on this computer. When you choose it, your message and matching records go to its provider. Used {used} times in the last 30 days.",
    ko: "Codex는 이 컴퓨터에 로그인된 계정으로 명령으로 실행됩니다. 고르면 메시지와 관련 레코드가 제공사로 갑니다. 최근 30일 동안 {used}회 사용했습니다.",
    ja: "Codex はこのコンピューターでログイン済みのアカウントのコマンドとして動きます。選ぶとメッセージと関連するレコードが提供元に送られます。過去 30 日間に {used} 回使いました。",
  },
  "leaves.ollama.local": {
    en: "Ollama runs models on this computer. Requests to them stay here.",
    ko: "Ollama는 이 컴퓨터에서 모델을 실행합니다. 그 모델로 보내는 요청은 이 컴퓨터에 머뭅니다.",
    ja: "Ollama はこのコンピューターでモデルを動かします。そこへのリクエストはここに留まります。",
  },
  "leaves.ollama.other": {
    en: "Ollama is set to run on another computer, so what you send to it leaves this computer.",
    ko: "Ollama가 다른 컴퓨터에서 실행되도록 설정되어 있어, 보내는 내용이 이 컴퓨터를 나갑니다.",
    ja: "Ollama は別のコンピューターで動く設定のため、送る内容はこのコンピューターの外に出ます。",
  },
  "leaves.ollama.cloud": {
    en: "Ollama is running models on Ollama's servers, so what you send to them leaves this computer.",
    ko: "Ollama가 Ollama 서버에서 모델을 실행하고 있어, 보내는 내용이 이 컴퓨터를 나갑니다.",
    ja: "Ollama が Ollama のサーバーでモデルを動かしているため、送る内容はこのコンピューターの外に出ます。",
  },
  "leaves.mcp.none": { en: "No MCP server is switched on.", ko: "켜져 있는 MCP 서버가 없습니다.", ja: "有効な MCP サーバーはありません。" },
  "leaves.mcp.some": {
    en: "MCP servers switched on: {servers} ({programs} programs on this computer, {remote} at a network address). {ask} tools ask before each call; {free} may run without asking. A tool can send what it gets anywhere.",
    ko: "켜져 있는 MCP 서버: {servers}개(이 컴퓨터의 프로그램 {programs}개, 네트워크 주소 {remote}개). 도구 {ask}개는 호출할 때마다 묻고, {free}개는 묻지 않고 실행될 수 있습니다. 도구는 받은 내용을 어디로든 보낼 수 있습니다.",
    ja: "有効な MCP サーバー: {servers} 件(このコンピューターのプログラム {programs} 件、ネットワーク上のアドレス {remote} 件)。ツール {ask} 件は呼び出しごとに確認し、{free} 件は確認なしで動くことがあります。ツールは受け取った内容をどこへでも送れます。",
  },
  "leaves.messengers.none": { en: "No messenger is connected.", ko: "연결된 메신저가 없습니다.", ja: "接続されたメッセンジャーはありません。" },
  "leaves.messenger.imessage": {
    en: "iMessage is connected through BlueBubbles Server. It reads the chat you chose and sends your answers there.",
    ko: "iMessage가 BlueBubbles Server를 통해 연결되어 있습니다. 고른 대화를 읽고 답변을 그곳으로 보냅니다.",
    ja: "iMessage が BlueBubbles Server 経由で接続されています。選んだチャットを読み、回答をそこへ送ります。",
  },
  "leaves.messenger.telegram": {
    en: "Telegram is connected. It reads the chat you chose and sends your answers there.",
    ko: "Telegram이 연결되어 있습니다. 고른 대화를 읽고 답변을 그곳으로 보냅니다.",
    ja: "Telegram が接続されています。選んだチャットを読み、回答をそこへ送ります。",
  },
  "leaves.messenger.slack": {
    en: "Slack is connected. It reads the chat you chose and sends your answers there.",
    ko: "Slack이 연결되어 있습니다. 고른 대화를 읽고 답변을 그곳으로 보냅니다.",
    ja: "Slack が接続されています。選んだチャットを読み、回答をそこへ送ります。",
  },
  "leaves.messenger.whatsapp": {
    en: "WhatsApp is connected. It reads the chat you chose and sends your answers there.",
    ko: "WhatsApp이 연결되어 있습니다. 고른 대화를 읽고 답변을 그곳으로 보냅니다.",
    ja: "WhatsApp が接続されています。選んだチャットを読み、回答をそこへ送ります。",
  },
  "leaves.web-search": {
    en: "A web search leaves this computer. Solum searches the web only when you ask for it in a chat with Claude or Codex.",
    ko: "웹 검색은 이 컴퓨터를 나갑니다. Solum은 Claude 또는 Codex와의 대화에서 요청할 때만 웹을 검색합니다.",
    ja: "ウェブ検索はこのコンピューターの外に出ます。Solum は Claude または Codex とのチャットで頼んだときだけウェブを検索します。",
  },
  "leaves.gate.strict": {
    en: "Execution gate: strict. An agent may only read and propose memory; everything else needs you.",
    ko: "실행 게이트: 엄격. 에이전트는 메모리를 읽고 제안만 할 수 있으며, 나머지는 직접 해야 합니다.",
    ja: "実行ゲート: 厳格。エージェントはメモリの読み取りと提案だけができ、それ以外は自分で行います。",
  },
  "leaves.gate.standard": {
    en: "Execution gate: standard. An agent may read memory and records, add records and propose memory; other changes need you.",
    ko: "실행 게이트: 표준. 에이전트는 메모리와 레코드를 읽고, 레코드를 추가하고, 메모리를 제안할 수 있으며, 다른 변경은 직접 해야 합니다.",
    ja: "実行ゲート: 標準。エージェントはメモリとレコードを読み、レコードを追加し、メモリを提案できます。それ以外の変更は自分で行います。",
  },

  "kept.captures.forever": { en: "Captures: kept until you delete them.", ko: "캡처: 직접 지울 때까지 보관합니다.", ja: "キャプチャ: 自分で消すまで保持します。" },
  "kept.captures.days": { en: "Captures: removed after {days} days.", ko: "캡처: {days}일 후에 삭제됩니다.", ja: "キャプチャ: {days} 日後に削除されます。" },
  "kept.sound.forever": { en: "Meeting recordings: kept until you delete them.", ko: "회의 녹음: 직접 지울 때까지 보관합니다.", ja: "会議の録音: 自分で消すまで保持します。" },
  "kept.sound.days": {
    en: "Meeting recordings: removed after {days} days. Their text stays.",
    ko: "회의 녹음: {days}일 후에 삭제됩니다. 대화 내용은 남습니다.",
    ja: "会議の録音: {days} 日後に削除されます。文字おこしは残ります。",
  },
  "kept.trash.forever": {
    en: "Deleted records: kept in the trash until you delete them for good.",
    ko: "삭제한 레코드: 완전히 지울 때까지 휴지통에 보관합니다.",
    ja: "削除したレコード: 完全に消すまでゴミ箱に保持します。",
  },
  "kept.trash.days": {
    en: "Deleted records: removed from the trash after {days} days.",
    ko: "삭제한 레코드: {days}일 후에 휴지통에서 삭제됩니다.",
    ja: "削除したレコード: {days} 日後にゴミ箱から削除されます。",
  },
  "kept.requests.forever": {
    en: "The list of what was sent: kept until you delete it.",
    ko: "보낸 내용 목록: 직접 지울 때까지 보관합니다.",
    ja: "送った内容の一覧: 自分で消すまで保持します。",
  },
  "kept.requests.days": { en: "The list of what was sent: kept for {days} days.", ko: "보낸 내용 목록: {days}일 동안 보관합니다.", ja: "送った内容の一覧: {days} 日間保持します。" },
  "kept.exact-words.off": { en: "Exact words of requests: not kept.", ko: "요청의 정확한 문구: 보관하지 않습니다.", ja: "リクエストの正確な文面: 保持しません。" },
  "kept.exact-words.on": { en: "Exact words of requests: kept with the list.", ko: "요청의 정확한 문구: 목록과 함께 보관합니다.", ja: "リクエストの正確な文面: 一覧と一緒に保持します。" },

  "never.telemetry": {
    en: "Solum has no telemetry and sends no usage reports.",
    ko: "Solum에는 텔레메트리가 없고 사용 기록을 보내지 않습니다.",
    ja: "Solum にはテレメトリーがなく、利用レポートを送りません。",
  },
  "never.crash-reports": { en: "Solum sends no crash reports.", ko: "Solum은 충돌 보고서를 보내지 않습니다.", ja: "Solum はクラッシュレポートを送りません。" },
  "never.request-list": {
    en: "The list of what was sent stays in One DB and is sent nowhere. Connected MCP agents have no tool for it.",
    ko: "보낸 내용 목록은 One DB에만 있고 어디로도 보내지 않습니다. 연결된 MCP 에이전트에는 이를 읽는 도구가 없습니다.",
    ja: "送った内容の一覧は One DB にだけあり、どこへも送りません。接続された MCP エージェントにはそれを読むツールがありません。",
  },
  "never.problem-report": {
    en: "A problem report is made only when you ask, is kept nowhere, and is sent nowhere.",
    ko: "문제 보고서는 요청할 때만 만들어지고, 어디에도 저장하거나 보내지 않습니다.",
    ja: "問題レポートは頼んだときだけ作られ、どこにも保存せず、どこへも送りません。",
  },
} as const satisfies Record<string, Record<PrivacyLocale, string>>;

export type PrivacyTextKey = keyof typeof PRIVACY_SUMMARY_TEXTS;

/** A whole number from a count, size or switch. Anything else becomes 0, so no text of the user can come in here. */
const whole = (value: unknown, max = Number.MAX_SAFE_INTEGER): number => {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 0;
  return Math.min(Math.max(0, number), max);
};

/** Only numbers go into a sentence; fixed names and fixed choices have sentences of their own. */
const megabytesOf = (bytes: unknown): number => Math.round((whole(bytes) / 1_048_576) * 10) / 10;

const DAY_MAX = 36_500;
const daysOf = (value: unknown): number => whole(value, DAY_MAX);

export interface PrivacySummaryItem {
  /** Stable for the same line across builds. */
  id: string;
  group: PrivacyGroup;
  tag: PrivacyTag;
  key: PrivacyTextKey;
  /** Whole numbers only: counts, sizes and days. */
  params?: Record<string, number>;
  /** The setting that changes this line, such as `privacy.sentRetentionDays`. */
  setting?: string;
  /** Where the detail and the control are. */
  screen?: PrivacyScreen;
}

export interface PrivacySummary {
  version: 1;
  appVersion: string;
  /** ISO timestamp of when the summary was made. */
  generatedAt: string;
  items: PrivacySummaryItem[];
  counts: Record<PrivacyTag, number>;
}

/** `database` is the One DB file. `providers` and `messengers` are matched by fixed id; unknown ids are left out. */
export interface PrivacySummaryInput {
  appVersion: string;
  generatedAt: string;
  settings: SolumSettings;
  database: { bytes: number; encrypted: boolean; filePermissionsPrivate: boolean };
  counts: { records: number; chats: number; chatMessages: number; memoryPages: number; captures: number; meetings: number; attachments: number; trash: number };
  backups: { encrypted: boolean };
  models: {
    providers: readonly { id: string; available: boolean; usedLast30Days: number }[];
    ollama: "absent" | "this-computer" | "another-computer" | "ollama-cloud";
  };
  mcp: { enabledServers: number; programs: number; remoteAddresses: number; toolsAsk: number; toolsFree: number };
  messengers: readonly { id: string; enabled: boolean }[];
}

const PROVIDER_KEYS: Record<string, PrivacyTextKey> = { claude: "leaves.provider.claude", codex: "leaves.provider.codex" };
const MESSENGER_KEYS: Record<string, PrivacyTextKey> = {
  imessage: "leaves.messenger.imessage", telegram: "leaves.messenger.telegram", slack: "leaves.messenger.slack", whatsapp: "leaves.messenger.whatsapp",
};
const OLLAMA_STATES = ["absent", "this-computer", "another-computer", "ollama-cloud"] as const;
const VERSION = /^[0-9A-Za-z.+_-]{1,40}$/;

/** Builds the summary from a snapshot of settings, counts and fixed choices. Nothing of the user's written text is copied in. */
export function buildPrivacySummary(input: PrivacySummaryInput): PrivacySummary {
  const { settings } = input;
  const items: PrivacySummaryItem[] = [];
  const add = (item: PrivacySummaryItem) => { items.push(item); };

  // On this computer. Never a path: the live panel shows the workspace folder from its own data.
  add({ id: "local.workspace", group: "on-this-computer", tag: "local", key: "local.workspace", screen: "privacy" });
  add({ id: "local.database.size", group: "on-this-computer", tag: "local", key: "local.database.size", params: { megabytes: megabytesOf(input.database.bytes) }, screen: "storage" });
  if (input.database.encrypted) add({ id: "local.database.encrypted", group: "on-this-computer", tag: "local", key: "local.database.encrypted", screen: "storage" });
  else add({
    id: "local.database.plain", group: "on-this-computer", tag: "local",
    key: input.database.filePermissionsPrivate ? "local.database.not-encrypted-private" : "local.database.not-encrypted-shared", screen: "storage",
  });
  add({ id: "local.records", group: "on-this-computer", tag: "local", key: "local.records", params: { count: whole(input.counts.records) }, screen: "storage" });
  add({ id: "local.chats", group: "on-this-computer", tag: "local", key: "local.chats", params: { count: whole(input.counts.chats), messages: whole(input.counts.chatMessages) }, screen: "storage" });
  add({ id: "local.memory-pages", group: "on-this-computer", tag: "local", key: "local.memory-pages", params: { count: whole(input.counts.memoryPages) }, screen: "memory" });
  add({ id: "local.captures", group: "on-this-computer", tag: "local", key: "local.captures", params: { count: whole(input.counts.captures) }, screen: "memory" });
  add({ id: "local.meetings", group: "on-this-computer", tag: "local", key: "local.meetings", params: { count: whole(input.counts.meetings) }, screen: "storage" });
  add({ id: "local.attachments", group: "on-this-computer", tag: "local", key: "local.attachments", params: { count: whole(input.counts.attachments) }, screen: "storage" });
  add({ id: "local.trash", group: "on-this-computer", tag: "local", key: "local.trash", params: { count: whole(input.counts.trash) }, screen: "storage" });
  const backupFolder = typeof settings.advanced.backupDir === "string" && settings.advanced.backupDir.trim() !== "";
  if (!backupFolder) add({ id: "local.backups", group: "on-this-computer", tag: "local", key: "local.backups.none", setting: "advanced.backupDir", screen: "storage" });
  else add({
    id: "local.backups", group: "on-this-computer", tag: "local",
    key: input.backups.encrypted ? "local.backups.encrypted" : "local.backups.not-encrypted",
    params: { kept: whole(settings.advanced.backupsKept, 1000) }, setting: "advanced.backupsKept", screen: "storage",
  });
  const exclusion = (value: unknown) => (Array.isArray(value) ? value.length : 0);
  add({
    id: "local.exclusions", group: "on-this-computer", tag: "local", key: "local.exclusions",
    params: {
      apps: whole(exclusion(settings.privacy.excludeApps)), notificationApps: whole(exclusion(settings.privacy.excludeNotificationApps)),
      notificationKeywords: whole(exclusion(settings.privacy.excludeNotificationKeywords)),
    },
    setting: "privacy.excludeApps", screen: "privacy",
  });

  // Can leave this computer only when the user asks a model or a tool.
  const routing = settings.models.routingMode === "auto" ? "auto" : "manual";
  add({
    id: "can-leave.routing", group: "can-leave", tag: routing === "auto" ? "leaves" : "optional",
    key: routing === "auto" ? "leaves.routing.auto" : "leaves.routing.manual", setting: "models.routingMode", screen: "models",
  });
  const providers = new Map<string, { available: boolean; used: number }>();
  for (const provider of Array.isArray(input.models.providers) ? input.models.providers : []) {
    if (!Object.hasOwn(PROVIDER_KEYS, provider?.id) || providers.has(provider.id)) continue;
    providers.set(provider.id, { available: provider.available === true, used: whole(provider.usedLast30Days, 1_000_000_000) });
  }
  for (const [id, key] of Object.entries(PROVIDER_KEYS)) {
    const provider = providers.get(id);
    if (!provider || (!provider.available && provider.used === 0)) continue;
    add({ id: `can-leave.provider.${id}`, group: "can-leave", tag: "leaves", key, params: { used: provider.used }, setting: "models.defaultProvider", screen: "models" });
  }
  const ollama = (OLLAMA_STATES as readonly string[]).includes(input.models.ollama) ? input.models.ollama : "absent";
  if (ollama === "this-computer") add({ id: "can-leave.ollama", group: "can-leave", tag: "local", key: "leaves.ollama.local", screen: "models" });
  else if (ollama === "another-computer") add({ id: "can-leave.ollama", group: "can-leave", tag: "leaves", key: "leaves.ollama.other", screen: "models" });
  else if (ollama === "ollama-cloud") add({ id: "can-leave.ollama", group: "can-leave", tag: "leaves", key: "leaves.ollama.cloud", screen: "models" });
  const servers = whole(input.mcp.enabledServers, 100_000);
  if (servers === 0) add({ id: "can-leave.mcp", group: "can-leave", tag: "local", key: "leaves.mcp.none", setting: "connections.mcpServerEnabled", screen: "connections" });
  else {
    const ask = whole(input.mcp.toolsAsk, 1_000_000), free = whole(input.mcp.toolsFree, 1_000_000);
    add({
      id: "can-leave.mcp", group: "can-leave", tag: free === 0 ? "optional" : "leaves", key: "leaves.mcp.some",
      params: { servers, programs: whole(input.mcp.programs, servers), remote: whole(input.mcp.remoteAddresses, servers), ask, free },
      setting: "connections.mcpServerEnabled", screen: "connections",
    });
  }
  const enabledMessengers = new Set<string>();
  for (const messenger of Array.isArray(input.messengers) ? input.messengers : []) {
    if (messenger?.enabled === true && Object.hasOwn(MESSENGER_KEYS, messenger.id)) enabledMessengers.add(messenger.id);
  }
  if (enabledMessengers.size === 0) add({ id: "can-leave.messengers", group: "can-leave", tag: "local", key: "leaves.messengers.none", screen: "connections" });
  else for (const id of Object.keys(MESSENGER_KEYS)) {
    if (enabledMessengers.has(id)) add({ id: `can-leave.messenger.${id}`, group: "can-leave", tag: "leaves", key: MESSENGER_KEYS[id]!, screen: "connections" });
  }
  add({ id: "can-leave.web-search", group: "can-leave", tag: "optional", key: "leaves.web-search", screen: "models" });
  const strict = settings.privacy.gateStrictness === "strict";
  add({ id: "can-leave.gate", group: "can-leave", tag: "local", key: strict ? "leaves.gate.strict" : "leaves.gate.standard", setting: "privacy.gateStrictness", screen: "privacy" });

  // Kept for. Each line names the setting that changes it.
  const foreverOrDays = (value: unknown, base: "kept.captures" | "kept.sound" | "kept.trash" | "kept.requests", setting: string, screen: PrivacyScreen): PrivacySummaryItem => {
    const days = daysOf(value);
    return days === 0
      ? { id: `kept.${base.slice(5)}`, group: "kept-for", tag: "local", key: `${base}.forever`, setting, screen }
      : { id: `kept.${base.slice(5)}`, group: "kept-for", tag: "local", key: `${base}.days`, params: { days }, setting, screen };
  };
  add(foreverOrDays(settings.advanced.dataRetentionDays, "kept.captures", "advanced.dataRetentionDays", "memory"));
  add(foreverOrDays(settings.advanced.soundRetentionDays, "kept.sound", "advanced.soundRetentionDays", "memory"));
  add(foreverOrDays(settings.advanced.trashRetentionDays, "kept.trash", "advanced.trashRetentionDays", "storage"));
  add(foreverOrDays(settings.privacy.sentRetentionDays, "kept.requests", "privacy.sentRetentionDays", "whatLeaves"));
  add({
    id: "kept.exact-words", group: "kept-for", tag: "local",
    key: settings.privacy.keepSentText === true ? "kept.exact-words.on" : "kept.exact-words.off", setting: "privacy.keepSentText", screen: "whatLeaves",
  });

  // Never sent by Solum.
  add({ id: "never.telemetry", group: "never-sent", tag: "local", key: "never.telemetry" });
  add({ id: "never.crash-reports", group: "never-sent", tag: "local", key: "never.crash-reports" });
  add({ id: "never.request-list", group: "never-sent", tag: "local", key: "never.request-list", screen: "whatLeaves" });
  add({ id: "never.problem-report", group: "never-sent", tag: "local", key: "never.problem-report", screen: "whatLeaves" });

  const counts: Record<PrivacyTag, number> = { local: 0, leaves: 0, optional: 0 };
  for (const item of items) counts[item.tag]++;
  const version = VERSION.test(input.appVersion) ? input.appVersion : "0.0.0";
  const when = new Date(input.generatedAt);
  const generatedAt = Number.isNaN(when.getTime()) ? new Date(0).toISOString() : when.toISOString();
  return { version: 1, appVersion: version, generatedAt, items, counts };
}

function fill(template: string, params: Record<string, number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (hole, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : hole));
}

/** One line of the summary in the user's language. Only numbers from `item.params` go into the sentence. */
export function privacySummaryLine(item: PrivacySummaryItem, locale: PrivacyLocale = "en"): string {
  return fill(PRIVACY_SUMMARY_TEXTS[item.key][locale], item.params);
}

/** The setting beside the line, in the user's language. A setting path is fixed schema text, never user data. */
export function privacySummarySetting(item: Pick<PrivacySummaryItem, "setting">, locale: PrivacyLocale = "en"): string | undefined {
  if (!item.setting) return undefined;
  return fill(PRIVACY_SUMMARY_TEXTS["line.setting"][locale], {}).replace("{setting}", item.setting);
}

const GROUP_ORDER: PrivacyGroup[] = ["on-this-computer", "can-leave", "kept-for", "never-sent"];
const SECTION_KEY: Record<PrivacyGroup, PrivacyTextKey> = {
  "on-this-computer": "section.on-this-computer", "can-leave": "section.can-leave", "kept-for": "section.kept-for", "never-sent": "section.never-sent",
};

/**
 * The summary as Markdown, for sharing with an IT reviewer or a company licence request. It holds only fixed
 * sentences, counts, switches, fixed choices, the app version and the date — no title, message, path or name.
 */
export function privacySummaryMarkdown(summary: PrivacySummary, locale: PrivacyLocale = "en"): string {
  const title = PRIVACY_SUMMARY_TEXTS["summary.title"][locale];
  const date = new Date(summary.generatedAt);
  const byline = fill(PRIVACY_SUMMARY_TEXTS["summary.byline"][locale], {})
    .replace("{version}", VERSION.test(summary.appVersion) ? summary.appVersion : "0.0.0")
    .replace("{date}", Number.isNaN(date.getTime()) ? "unknown" : date.toISOString().slice(0, 10));
  const lines = [`# ${title}`, "", byline];
  for (const group of GROUP_ORDER) {
    const items = summary.items.filter((item) => item.group === group);
    if (!items.length) continue;
    lines.push("", `## ${PRIVACY_SUMMARY_TEXTS[SECTION_KEY[group]][locale]}`, "");
    for (const item of items) {
      const setting = privacySummarySetting(item, locale);
      lines.push(`- **${PRIVACY_SUMMARY_TEXTS[`tag.${item.tag}`][locale]}** — ${privacySummaryLine(item, locale)}${setting ? ` ${setting}` : ""}`);
    }
  }
  return lines.join("\n") + "\n";
}
