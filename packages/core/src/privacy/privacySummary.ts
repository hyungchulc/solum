// The desktop app imports this file too, so nothing here may need Node at run time.
//
// A privacy summary for the workspace as it is now (issue #232), built from counts, switches and choices from
// fixed lists only — never from record titles, message text, paths, names, addresses or other user data. The
// live panel is drawn from these items; the Markdown is the same text as a dated file for an IT reviewer.

import type { Language } from "../languages.js";
import type { SolumSettings } from "../types.js";
import { MORE_SUMMARY_TEXTS } from "./summaryTexts/index.js";

export type PrivacyLocale = Language;

export type PrivacyGroup = "on-this-computer" | "can-leave" | "kept-for" | "never-sent";
/** `local` stays here; `leaves` can go to a destination the user set up; `optional` leaves only after an extra click in the moment. */
export type PrivacyTag = "local" | "leaves" | "optional";
/** The screen that shows the details and lets the user change the line. */
export type PrivacyScreen = "privacy" | "models" | "connections" | "memory" | "storage" | "whatLeaves";

/** The same sentence for each company whose official API is asked with a key of the user's own. */
const withKey = (company: string, api = "") => ({
  en: `Solum asks ${company}${api} directly with your own API key when you choose one of its models. The company then gets your message, earlier messages and answers of that chat, workspace notes (memory excerpts and attached file excerpts), record excerpts when you ask about your records, and your standing rules, and bills you for it. The key itself stays in the secure storage of this computer. Used {used} times in the last 30 days.`,
  ko: `${company}${api} 모델을 고르면 Solum이 직접 입력하신 API 키로 바로 요청합니다. 메시지, 그 채팅의 이전 메시지와 답변, 작업 공간 메모(메모리 발췌와 첨부 파일 발췌), 기록에 대해 물을 때 그 기록 발췌, 사용자의 상시 지침이 그 회사로 가고 비용이 청구됩니다. 키 자체는 이 컴퓨터의 보안 저장소에 있습니다. 최근 30일 동안 {used}회 사용했습니다.`,
  ja: `${company}${api} のモデルを選ぶと、Solum は入力された API キーで直接リクエストします。メッセージ、そのチャットの以前のメッセージと回答、ワークスペースのノート(メモリの抜粋と添付ファイルの抜粋)、レコードについて尋ねるときはそのレコードの抜粋、常設の指示がその会社に送られ、料金が請求されます。キー自体はこのコンピューターの安全な保管場所にあります。過去 30 日間に {used} 回使いました。`,
});

/**
 * Fixed sentences of the summary. Those of the other languages are in summaryTexts. Nothing from the user's workspace is ever put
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
    en: "Can leave this computer when you ask a model or a tool, or to a backup folder you chose",
    ko: "모델이나 도구를 요청할 때, 또는 직접 고른 백업 폴더로 이 컴퓨터를 나갈 수 있음",
    ja: "モデルやツールを頼んだとき、または選んだバックアップフォルダーへ外に出るもの",
  },
  "section.kept-for": { en: "Kept for", ko: "보관 기간", ja: "保存期間" },
  "section.never-sent": { en: "Never sent by Solum", ko: "Solum이 보내지 않는 것", ja: "Solum が送らないもの" },
  "line.setting": { en: "(setting: {setting})", ko: "(설정: {setting})", ja: "(設定: {setting})" },

  "local.workspace": {
    en: "Workspace: a folder on this computer. If another app syncs that folder, that app copies it elsewhere too. This summary leaves the folder path out.",
    ko: "작업 공간: 이 컴퓨터의 폴더. 다른 앱이 그 폴더를 동기화하면 그 앱이 다른 곳으로도 복사합니다. 이 요약에는 폴더 경로를 넣지 않습니다.",
    ja: "ワークスペース: このコンピューター上のフォルダー。ほかのアプリがそのフォルダーを同期している場合、そのアプリが別の場所にもコピーします。この概要にはフォルダーのパスを含めません。",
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
  "local.records": { en: "Records in One DB: {count}", ko: "One DB 기록: {count}개", ja: "One DB のレコード: {count} 件" },
  "local.chats": { en: "Chats: {count} ({messages} messages)", ko: "채팅: {count}개(메시지 {messages}개)", ja: "チャット: {count} 件(メッセージ {messages} 件)" },
  "local.memory-pages": { en: "Memory pages: {count}", ko: "메모리 페이지: {count}개", ja: "メモリページ: {count} 件" },
  "local.captures": { en: "Captures: {count}", ko: "캡처: {count}개", ja: "キャプチャ: {count} 件" },
  "local.meetings": { en: "Meetings: {count}", ko: "회의: {count}개", ja: "会議: {count} 件" },
  "local.attachments": { en: "Attached files: {count}", ko: "첨부 파일: {count}개", ja: "添付ファイル: {count} 件" },
  "local.trash": { en: "Records in the trash: {count}", ko: "휴지통의 기록: {count}개", ja: "ゴミ箱のレコード: {count} 件" },
  "local.backups.none": {
    en: "Backups: no folder is chosen, so Solum makes no backup.",
    ko: "백업: 폴더를 고르지 않아 Solum이 백업을 만들지 않습니다.",
    ja: "バックアップ: フォルダーが選ばれていないため、Solum はバックアップを作りません。",
  },
  // A backup is a full copy of that moment, so an earlier copy stays after a delete or retention, and the folder
  // the user chose can be on another disk, a network drive or a synced folder. The encryption setting only applies to
  // new backups: ones made earlier stay as they were (plain, or encrypted with the passphrase set then). `kept` is the
  // configured number of scheduled backups of this workspace (up to that many; backups the user made stay).
  "backups.this-computer.not-encrypted": {
    en: "Backups go to the folder you chose in Settings, which is on this computer. The setting asks for {kept} scheduled backups of this workspace to keep; older scheduled ones beyond that number are removed only when the scheduled backup job runs and succeeds, and damaged backups, the newest complete one and ones you make yourself stay, so the number kept can be fewer or more than {kept}. New backups are not encrypted and are protected by file permissions only; backups made while encryption was on stay encrypted with the passphrase set then. Each backup is a copy of the database (including the list of what was sent and any exact request words kept then), the files in uploads and recordings that it lists and the memory folders in the workspace, as they were then; files missing on disk or that are links, and memory folders outside the workspace, are left out, and a backup says when it is not complete. What you delete later stays in older backups, and retention does not delete them.",
    ko: "백업은 설정에서 고른 폴더로 갑니다. 이 폴더는 이 컴퓨터에 있습니다. 설정은 이 작업 공간의 예약 백업을 {kept}개 보관하도록 정한 것입니다. 그 수를 넘는 오래된 예약 백업은 예약 백업 작업이 실행되어 성공했을 때만 삭제되며, 손상된 백업과 가장 최근의 완전한 백업, 직접 만든 백업은 남으므로 실제 보관 수는 {kept}개보다 적거나 많을 수 있습니다. 새 백업은 암호화되지 않고 파일 권한으로만 보호됩니다. 암호화가 켜져 있을 때 만든 백업은 그때 설정한 암호 문구로 암호화된 채 남습니다. 백업마다 그때의 데이터베이스(보낸 내용 목록과 그때 보관하던 요청의 정확한 문구 포함), 데이터베이스가 나열하는 uploads·recordings 파일, 작업 공간 안의 메모리 폴더를 복사합니다. 디스크에 없거나 링크인 파일과 작업 공간 밖의 메모리 폴더는 빠지며, 빠진 것이 있으면 백업에 완전하지 않다고 표시됩니다. 나중에 지운 내용도 이전 백업에 남아 있으며 보관 기간 설정은 백업을 지우지 않습니다.",
    ja: "バックアップは設定で選んだフォルダーに保存されます。そのフォルダーはこのコンピューター上にあります。設定はこのワークスペースの予約バックアップを {kept} 件保持するための指定です。その数を超える古い予約バックアップは、予約バックアップのジョブが実行されて成功したときにだけ削除され、壊れたバックアップ、最も新しい完全なバックアップ、自分で作ったバックアップは残るため、実際に保持される数は {kept} 件より少なくも多くもなり得ます。新しいバックアップは暗号化されず、ファイルの権限だけで保護されます。暗号化がオンの間に作ったバックアップは、そのとき設定したパスフレーズで暗号化されたまま残ります。各バックアップはその時点のデータベース(送った内容の一覧と、そのとき保持していたリクエストの正確な文面を含む)、データベースが挙げる uploads と recordings のファイル、ワークスペース内のメモリフォルダーをコピーします。ディスクにないファイルやリンク、ワークスペース外のメモリフォルダーは含まれず、欠けたものがあるとバックアップに完全ではないと表示されます。後で消したものも古いバックアップに残り、保存期間の設定では削除されません。",
  },
  "backups.this-computer.encrypted": {
    en: "Backups go to the folder you chose in Settings, which is on this computer. The setting asks for {kept} scheduled backups of this workspace to keep; older scheduled ones beyond that number are removed only when the scheduled backup job runs and succeeds, and damaged backups, the newest complete one and ones you make yourself stay, so the number kept can be fewer or more than {kept}. New backups are encrypted with the passphrase you set; each encrypted backup needs the passphrase it was made with, and backups made before you turned encryption on are not encrypted. Each backup is a copy of the database (including the list of what was sent and any exact request words kept then), the files in uploads and recordings that it lists and the memory folders in the workspace, as they were then; files missing on disk or that are links, and memory folders outside the workspace, are left out, and a backup says when it is not complete. What you delete later stays in older backups, and retention does not delete them.",
    ko: "백업은 설정에서 고른 폴더로 갑니다. 이 폴더는 이 컴퓨터에 있습니다. 설정은 이 작업 공간의 예약 백업을 {kept}개 보관하도록 정한 것입니다. 그 수를 넘는 오래된 예약 백업은 예약 백업 작업이 실행되어 성공했을 때만 삭제되며, 손상된 백업과 가장 최근의 완전한 백업, 직접 만든 백업은 남으므로 실제 보관 수는 {kept}개보다 적거나 많을 수 있습니다. 새 백업은 설정한 암호 문구로 암호화됩니다. 암호화된 백업은 만들 때 쓴 암호 문구가 있어야 열 수 있고, 암호화를 켜기 전에 만든 백업은 암호화되어 있지 않습니다. 백업마다 그때의 데이터베이스(보낸 내용 목록과 그때 보관하던 요청의 정확한 문구 포함), 데이터베이스가 나열하는 uploads·recordings 파일, 작업 공간 안의 메모리 폴더를 복사합니다. 디스크에 없거나 링크인 파일과 작업 공간 밖의 메모리 폴더는 빠지며, 빠진 것이 있으면 백업에 완전하지 않다고 표시됩니다. 나중에 지운 내용도 이전 백업에 남아 있으며 보관 기간 설정은 백업을 지우지 않습니다.",
    ja: "バックアップは設定で選んだフォルダーに保存されます。そのフォルダーはこのコンピューター上にあります。設定はこのワークスペースの予約バックアップを {kept} 件保持するための指定です。その数を超える古い予約バックアップは、予約バックアップのジョブが実行されて成功したときにだけ削除され、壊れたバックアップ、最も新しい完全なバックアップ、自分で作ったバックアップは残るため、実際に保持される数は {kept} 件より少なくも多くもなり得ます。新しいバックアップは設定したパスフレーズで暗号化されます。暗号化されたバックアップは作ったときのパスフレーズが必要で、暗号化をオンにする前に作ったバックアップは暗号化されていません。各バックアップはその時点のデータベース(送った内容の一覧と、そのとき保持していたリクエストの正確な文面を含む)、データベースが挙げる uploads と recordings のファイル、ワークスペース内のメモリフォルダーをコピーします。ディスクにないファイルやリンク、ワークスペース外のメモリフォルダーは含まれず、欠けたものがあるとバックアップに完全ではないと表示されます。後で消したものも古いバックアップに残り、保存期間の設定では削除されません。",
  },
  "backups.elsewhere.not-encrypted": {
    en: "Backups go to the folder you chose in Settings. That folder may be on another disk, a network drive or a synced folder, so backups can be outside this computer. The setting asks for {kept} scheduled backups of this workspace to keep; older scheduled ones beyond that number are removed only when the scheduled backup job runs and succeeds, and damaged backups, the newest complete one and ones you make yourself stay, so the number kept can be fewer or more than {kept}. New backups are not encrypted: anyone who can open that folder can read them; backups made while encryption was on stay encrypted with the passphrase set then. Each backup is a copy of the database (including the list of what was sent and any exact request words kept then), the files in uploads and recordings that it lists and the memory folders in the workspace, as they were then; files missing on disk or that are links, and memory folders outside the workspace, are left out, and a backup says when it is not complete. What you delete later stays in older backups, and retention does not delete them.",
    ko: "백업은 설정에서 고른 폴더로 갑니다. 그 폴더는 다른 디스크, 네트워크 드라이브 또는 동기화 폴더일 수 있어 백업이 이 컴퓨터 밖으로 나갈 수 있습니다. 설정은 이 작업 공간의 예약 백업을 {kept}개 보관하도록 정한 것입니다. 그 수를 넘는 오래된 예약 백업은 예약 백업 작업이 실행되어 성공했을 때만 삭제되며, 손상된 백업과 가장 최근의 완전한 백업, 직접 만든 백업은 남으므로 실제 보관 수는 {kept}개보다 적거나 많을 수 있습니다. 새 백업은 암호화되지 않아 그 폴더를 열 수 있는 사람은 누구나 읽을 수 있습니다. 암호화가 켜져 있을 때 만든 백업은 그때 설정한 암호 문구로 암호화된 채 남습니다. 백업마다 그때의 데이터베이스(보낸 내용 목록과 그때 보관하던 요청의 정확한 문구 포함), 데이터베이스가 나열하는 uploads·recordings 파일, 작업 공간 안의 메모리 폴더를 복사합니다. 디스크에 없거나 링크인 파일과 작업 공간 밖의 메모리 폴더는 빠지며, 빠진 것이 있으면 백업에 완전하지 않다고 표시됩니다. 나중에 지운 내용도 이전 백업에 남아 있으며 보관 기간 설정은 백업을 지우지 않습니다.",
    ja: "バックアップは設定で選んだフォルダーに保存されます。そのフォルダーは別のディスク、ネットワークドライブ、同期フォルダーのことがあるため、バックアップがこのコンピューターの外に出ることがあります。設定はこのワークスペースの予約バックアップを {kept} 件保持するための指定です。その数を超える古い予約バックアップは、予約バックアップのジョブが実行されて成功したときにだけ削除され、壊れたバックアップ、最も新しい完全なバックアップ、自分で作ったバックアップは残るため、実際に保持される数は {kept} 件より少なくも多くもなり得ます。新しいバックアップは暗号化されず、そのフォルダーを開ける人は誰でも読めます。暗号化がオンの間に作ったバックアップは、そのとき設定したパスフレーズで暗号化されたまま残ります。各バックアップはその時点のデータベース(送った内容の一覧と、そのとき保持していたリクエストの正確な文面を含む)、データベースが挙げる uploads と recordings のファイル、ワークスペース内のメモリフォルダーをコピーします。ディスクにないファイルやリンク、ワークスペース外のメモリフォルダーは含まれず、欠けたものがあるとバックアップに完全ではないと表示されます。後で消したものも古いバックアップに残り、保存期間の設定では削除されません。",
  },
  "backups.elsewhere.encrypted": {
    en: "Backups go to the folder you chose in Settings. That folder may be on another disk, a network drive or a synced folder, so backups can be outside this computer. The setting asks for {kept} scheduled backups of this workspace to keep; older scheduled ones beyond that number are removed only when the scheduled backup job runs and succeeds, and damaged backups, the newest complete one and ones you make yourself stay, so the number kept can be fewer or more than {kept}. New backups are encrypted with the passphrase you set; each encrypted backup needs the passphrase it was made with, and backups made before you turned encryption on are not encrypted. Each backup is a copy of the database (including the list of what was sent and any exact request words kept then), the files in uploads and recordings that it lists and the memory folders in the workspace, as they were then; files missing on disk or that are links, and memory folders outside the workspace, are left out, and a backup says when it is not complete. What you delete later stays in older backups, and retention does not delete them.",
    ko: "백업은 설정에서 고른 폴더로 갑니다. 그 폴더는 다른 디스크, 네트워크 드라이브 또는 동기화 폴더일 수 있어 백업이 이 컴퓨터 밖으로 나갈 수 있습니다. 설정은 이 작업 공간의 예약 백업을 {kept}개 보관하도록 정한 것입니다. 그 수를 넘는 오래된 예약 백업은 예약 백업 작업이 실행되어 성공했을 때만 삭제되며, 손상된 백업과 가장 최근의 완전한 백업, 직접 만든 백업은 남으므로 실제 보관 수는 {kept}개보다 적거나 많을 수 있습니다. 새 백업은 설정한 암호 문구로 암호화됩니다. 암호화된 백업은 만들 때 쓴 암호 문구가 있어야 열 수 있고, 암호화를 켜기 전에 만든 백업은 암호화되어 있지 않습니다. 백업마다 그때의 데이터베이스(보낸 내용 목록과 그때 보관하던 요청의 정확한 문구 포함), 데이터베이스가 나열하는 uploads·recordings 파일, 작업 공간 안의 메모리 폴더를 복사합니다. 디스크에 없거나 링크인 파일과 작업 공간 밖의 메모리 폴더는 빠지며, 빠진 것이 있으면 백업에 완전하지 않다고 표시됩니다. 나중에 지운 내용도 이전 백업에 남아 있으며 보관 기간 설정은 백업을 지우지 않습니다.",
    ja: "バックアップは設定で選んだフォルダーに保存されます。そのフォルダーは別のディスク、ネットワークドライブ、同期フォルダーのことがあるため、バックアップがこのコンピューターの外に出ることがあります。設定はこのワークスペースの予約バックアップを {kept} 件保持するための指定です。その数を超える古い予約バックアップは、予約バックアップのジョブが実行されて成功したときにだけ削除され、壊れたバックアップ、最も新しい完全なバックアップ、自分で作ったバックアップは残るため、実際に保持される数は {kept} 件より少なくも多くもなり得ます。新しいバックアップは設定したパスフレーズで暗号化されます。暗号化されたバックアップは作ったときのパスフレーズが必要で、暗号化をオンにする前に作ったバックアップは暗号化されていません。各バックアップはその時点のデータベース(送った内容の一覧と、そのとき保持していたリクエストの正確な文面を含む)、データベースが挙げる uploads と recordings のファイル、ワークスペース内のメモリフォルダーをコピーします。ディスクにないファイルやリンク、ワークスペース外のメモリフォルダーは含まれず、欠けたものがあるとバックアップに完全ではないと表示されます。後で消したものも古いバックアップに残り、保存期間の設定では削除されません。",
  },
  "local.exclusions": {
    en: "Left out before anything is kept: {apps} excluded apps, {notificationApps} excluded notification apps and {notificationKeywords} excluded notification keywords.",
    ko: "저장하기 전에 제외: 제외한 앱 {apps}개, 제외한 알림 앱 {notificationApps}개, 제외한 알림 키워드 {notificationKeywords}개.",
    ja: "保存する前に除外: 除外アプリ {apps} 件、除外通知アプリ {notificationApps} 件、除外通知キーワード {notificationKeywords} 件。",
  },

  "leaves.routing.manual": {
    en: "Models run only when you choose one in a chat or a job.",
    ko: "채팅이나 작업에서 모델을 직접 고를 때만 모델이 실행됩니다.",
    ja: "チャットやジョブでモデルを選んだときだけモデルが動きます。",
  },
  "leaves.routing.quota": {
    en: "With Quota, Solum picks one of your connected programs for you. Tasks marked to stay on this computer still use Solum Local.",
    ko: "쿼터를 쓰면 Solum이 연결된 프로그램 중 하나를 대신 고릅니다. 이 컴퓨터에 머무르도록 표시한 작업은 계속 Solum Local을 씁니다.",
    ja: "クォータでは、Solumが接続済みのプログラムから1つを代わりに選びます。このコンピューターに留まると指定した作業は Solum Local のままです。",
  },
  "leaves.provider.claude": {
    en: "Claude Code runs as a command with the account signed in on this computer. When you choose it, its provider gets your message, earlier messages and answers of that chat, workspace notes (memory excerpts and attached file excerpts), record excerpts when you ask about your records, the tools offered and what they answer when you let it use tools, and your standing rules; search results when a web search is used. Used {used} times in the last 30 days.",
    ko: "Claude Code는 이 컴퓨터에 로그인된 계정으로 명령으로 실행됩니다. 고르면 메시지, 그 채팅의 이전 메시지와 답변, 작업 공간 메모(메모리 발췌와 첨부 파일 발췌), 기록에 대해 물을 때 그 기록 발췌, 도구 사용을 허용했을 때 제공한 도구와 도구의 응답, 사용자의 상시 지침이 제공사로 갑니다. 웹 검색을 쓰면 검색 결과도 갑니다. 최근 30일 동안 {used}회 사용했습니다.",
    ja: "Claude Code はこのコンピューターでログイン済みのアカウントのコマンドとして動きます。選ぶと、メッセージ、そのチャットの以前のメッセージと回答、ワークスペースのノート(メモリの抜粋と添付ファイルの抜粋)、レコードについて尋ねるときはそのレコードの抜粋、ツールの使用を許したときは提示したツールとその回答、ユーザーの常設の指示が提供元に送られます。ウェブ検索を使うときは検索結果も送られます。過去 30 日間に {used} 回使いました。",
  },
  "leaves.provider.codex": {
    en: "Codex runs as a command with the account signed in on this computer. When you choose it, its provider gets your message, earlier messages and answers of that chat, workspace notes (memory excerpts and attached file excerpts), record excerpts when you ask about your records, the tools offered and what they answer when you let it use tools, and your standing rules; search results when a web search is used. Used {used} times in the last 30 days.",
    ko: "Codex는 이 컴퓨터에 로그인된 계정으로 명령으로 실행됩니다. 고르면 메시지, 그 채팅의 이전 메시지와 답변, 작업 공간 메모(메모리 발췌와 첨부 파일 발췌), 기록에 대해 물을 때 그 기록 발췌, 도구 사용을 허용했을 때 제공한 도구와 도구의 응답, 사용자의 상시 지침이 제공사로 갑니다. 웹 검색을 쓰면 검색 결과도 갑니다. 최근 30일 동안 {used}회 사용했습니다.",
    ja: "Codex はこのコンピューターでログイン済みのアカウントのコマンドとして動きます。選ぶと、メッセージ、そのチャットの以前のメッセージと回答、ワークスペースのノート(メモリの抜粋と添付ファイルの抜粋)、レコードについて尋ねるときはそのレコードの抜粋、ツールの使用を許したときは提示したツールとその回答、ユーザーの常設の指示が提供元に送られます。ウェブ検索を使うときは検索結果も送られます。過去 30 日間に {used} 回使いました。",
  },
  "leaves.provider.grok": {
    en: "Grok CLI runs as a command with the account signed in on this computer. When you choose it, its provider gets your message, earlier messages and answers of that chat, workspace notes (memory excerpts and attached file excerpts), record excerpts when you ask about your records, the tools offered and what they answer when you let it use tools, and your standing rules. Used {used} times in the last 30 days.",
    ko: "Grok CLI는 이 컴퓨터에 로그인된 계정으로 명령으로 실행됩니다. 고르면 메시지, 그 채팅의 이전 메시지와 답변, 작업 공간 메모(메모리 발췌와 첨부 파일 발췌), 기록에 대해 물을 때 그 기록 발췌, 도구 사용을 허용했을 때 제공한 도구와 도구의 응답, 사용자의 상시 지침이 제공사로 갑니다. 최근 30일 동안 {used}회 사용했습니다.",
    ja: "Grok CLI はこのコンピューターでログイン済みのアカウントのコマンドとして動きます。選ぶと、メッセージ、そのチャットの以前のメッセージと回答、ワークスペースのノート(メモリの抜粋と添付ファイルの抜粋)、レコードについて尋ねるときはそのレコードの抜粋、ツールの使用を許したときは提示したツールとその回答、ユーザーの常設の指示が提供元に送られます。過去 30 日間に {used} 回使いました。",
  },
  "leaves.provider.agy": {
    en: "Antigravity CLI runs as the agy command with the account signed in on this computer. When you choose it, its provider gets your message, earlier messages and answers of that chat, workspace notes (memory excerpts and attached file excerpts), record excerpts when you ask about your records, the tools offered and what they answer when you let it use tools, and your standing rules. Used {used} times in the last 30 days.",
    ko: "Antigravity CLI는 이 컴퓨터에 로그인된 계정으로 agy 명령으로 실행됩니다. 고르면 메시지, 그 채팅의 이전 메시지와 답변, 작업 공간 메모(메모리 발췌와 첨부 파일 발췌), 기록에 대해 물을 때 그 기록 발췌, 도구 사용을 허용했을 때 제공한 도구와 도구의 응답, 사용자의 상시 지침이 제공사로 갑니다. 최근 30일 동안 {used}회 사용했습니다.",
    ja: "Antigravity CLI はこのコンピューターでログイン済みのアカウントの agy コマンドとして動きます。選ぶと、メッセージ、そのチャットの以前のメッセージと回答、ワークスペースのノート(メモリの抜粋と添付ファイルの抜粋)、レコードについて尋ねるときはそのレコードの抜粋、ツールの使用を許したときは提示したツールとその回答、ユーザーの常設の指示が提供元に送られます。過去 30 日間に {used} 回使いました。",
  },
  "leaves.provider.cursor-agent": {
    en: "Grok Build runs as a command with the account signed in on this computer. When you choose it, its provider gets your message, earlier messages and answers of that chat, workspace notes (memory excerpts and attached file excerpts), record excerpts when you ask about your records, the tools offered and what they answer when you let it use tools, and your standing rules. Used {used} times in the last 30 days.",
    ko: "Grok Build는 이 컴퓨터에 로그인된 계정으로 명령으로 실행됩니다. 고르면 메시지, 그 채팅의 이전 메시지와 답변, 작업 공간 메모(메모리 발췌와 첨부 파일 발췌), 기록에 대해 물을 때 그 기록 발췌, 도구 사용을 허용했을 때 제공한 도구와 도구의 응답, 사용자의 상시 지침이 제공사로 갑니다. 최근 30일 동안 {used}회 사용했습니다.",
    ja: "Grok Build はこのコンピューターでログイン済みのアカウントのコマンドとして動きます。選ぶと、メッセージ、そのチャットの以前のメッセージと回答、ワークスペースのノート(メモリの抜粋と添付ファイルの抜粋)、レコードについて尋ねるときはそのレコードの抜粋、ツールの使用を許したときは提示したツールとその回答、ユーザーの常設の指示が提供元に送られます。過去 30 日間に {used} 回使いました。",
  },
  "leaves.provider.opencode": {
    en: "OpenCode runs as a command and needs no account. When you choose it, its provider gets your message, earlier messages and answers of that chat, workspace notes (memory excerpts and attached file excerpts), record excerpts when you ask about your records, the tools offered and what they answer when you let it use tools, and your standing rules. Used {used} times in the last 30 days.",
    ko: "OpenCode는 계정 없이 명령으로 실행됩니다. 고르면 메시지, 그 채팅의 이전 메시지와 답변, 작업 공간 메모(메모리 발췌와 첨부 파일 발췌), 기록에 대해 물을 때 그 기록 발췌, 도구 사용을 허용했을 때 제공한 도구와 도구의 응답, 사용자의 상시 지침이 제공사로 갑니다. 최근 30일 동안 {used}회 사용했습니다.",
    ja: "OpenCode はアカウントなしでコマンドとして動きます。選ぶと、メッセージ、そのチャットの以前のメッセージと回答、ワークスペースのノート(メモリの抜粋と添付ファイルの抜粋)、レコードについて尋ねるときはそのレコードの抜粋、ツールの使用を許したときは提示したツールとその回答、ユーザーの常設の指示が提供元に送られます。過去 30 日間に {used} 回使いました。",
  },
  "leaves.provider.openai-api": withKey("OpenAI"),
  "leaves.provider.anthropic-api": withKey("Anthropic"),
  "leaves.provider.xai-api": withKey("xAI"),
  "leaves.provider.gemini-api": withKey("Google", " (Gemini)"),
  "leaves.ollama.local": {
    en: "Ollama runs models on this computer. Requests to them stay here.",
    ko: "Ollama는 이 컴퓨터에서 모델을 실행합니다. 그 모델로 보내는 요청은 이 컴퓨터에 머뭅니다.",
    ja: "Ollama はこのコンピューターでモデルを動かします。そこへのリクエストはここに留まります。",
  },
  "leaves.apple": {
    en: "Apple Intelligence answers on this Mac. Requests to it stay here.",
    ko: "Apple Intelligence는 이 Mac에서 답합니다. 거기로 보내는 요청은 이 Mac에 머뭅니다.",
    ja: "Apple Intelligence はこの Mac の中で答えます。そこへのリクエストはここに留まります。",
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
  // Solum's own MCP server (agents ask Solum) and the MCP tool servers the user added (Solum may call them) are
  // separate switches and are never counted or linked together.
  "leaves.mcp-server.on": {
    en: "Solum's own MCP server is on: agent programs that can reach it on this computer can ask Solum for records, memory and the actions the execution gate allows. What they get can then leave this computer.",
    ko: "Solum 자체 MCP 서버가 켜져 있습니다: 이 컴퓨터에서 접속할 수 있는 에이전트 프로그램이 실행 게이트가 허용하는 기록, 메모리, 작업을 Solum에 요청할 수 있습니다. 그렇게 받은 내용은 이 컴퓨터를 나갈 수 있습니다.",
    ja: "Solum 自身の MCP サーバーがオンです。このコンピューターで接続できるエージェントのプログラムが、実行ゲートが許すレコード、メモリ、操作を Solum に頼めます。そうして受け取った内容はこのコンピューターの外に出ることがあります。",
  },
  "leaves.mcp-server.off": {
    en: "Solum's own MCP server is off: no agent can ask Solum through it.",
    ko: "Solum 자체 MCP 서버가 꺼져 있습니다: 어떤 에이전트도 이를 통해 Solum에 요청할 수 없습니다.",
    ja: "Solum 自身の MCP サーバーがオフです。どのエージェントもこれを通じて Solum に頼めません。",
  },
  // Optional destination added by the inbox for cloud agents (#280): only while it is open.
  "leaves.inbox.open": {
    en: "The inbox for cloud agents is open: a task you leave for an agent such as Pickle or Muse goes through your tunnel to that agent, so what you write in a task leaves this computer, and it is recorded in the list of what was sent.",
    ko: "클라우드 에이전트 작업함이 열려 있습니다: Pickle이나 Muse 같은 에이전트에 맡긴 작업은 터널을 통해 그 에이전트로 가므로 작업에 쓴 내용이 이 컴퓨터를 나가며, 보낸 내용 목록에 기록됩니다.",
    ja: "クラウドエージェント用の受信箱が開いています。Pickle や Muse などのエージェントに残したタスクはトンネルを通ってそのエージェントに届くため、タスクに書いた内容はこのコンピューターの外に出て、送った内容の一覧に記録されます。",
  },
  "leaves.inbox.unknown": {
    en: "The inbox for cloud agents (such as Pickle or Muse) was not checked here. If it is open, a task you leave there goes through your tunnel to that agent, so what you write in a task leaves this computer, and it is recorded in the list of what was sent. Check Connections to see whether it is open.",
    ko: "클라우드 에이전트(Pickle, Muse 등) 작업함은 여기서 확인하지 않았습니다. 열려 있으면 그곳에 맡긴 작업이 터널을 통해 해당 에이전트로 가므로 작업에 쓴 내용이 이 컴퓨터를 나가고 보낸 내용 목록에 기록됩니다. 열려 있는지는 연결 화면에서 확인하세요.",
    ja: "クラウドエージェント(Pickle や Muse など)用の受信箱はここでは確認していません。開いている場合、残したタスクはトンネルを通ってそのエージェントに届くため、タスクに書いた内容はこのコンピューターの外に出て、送った内容の一覧に記録されます。開いているかどうかは「接続」で確認してください。",
  },
  "leaves.inbox.closed": {
    en: "The inbox for cloud agents is closed: no task goes out through it.",
    ko: "클라우드 에이전트 작업함이 닫혀 있어 이를 통해 나가는 작업이 없습니다.",
    ja: "クラウドエージェント用の受信箱は閉じているため、ここから出るタスクはありません。",
  },
  "leaves.mcp.none": { en: "No MCP tool server is added and switched on.", ko: "추가되어 켜져 있는 MCP 도구 서버가 없습니다.", ja: "追加されて有効な MCP ツールサーバーはありません。" },
  "leaves.mcp.some": {
    en: "MCP tool servers that Solum may call: {servers} switched on ({programs} programs on this computer, {remote} at a network address). {ask} tools ask before each call; {free} may run without asking. A tool can send what it gets anywhere.",
    ko: "Solum이 호출할 수 있는 MCP 도구 서버: {servers}개 켜짐(이 컴퓨터의 프로그램 {programs}개, 네트워크 주소 {remote}개). 도구 {ask}개는 호출할 때마다 묻고, {free}개는 묻지 않고 실행될 수 있습니다. 도구는 받은 내용을 어디로든 보낼 수 있습니다.",
    ja: "Solum が呼び出せる MCP ツールサーバー: {servers} 件が有効(このコンピューターのプログラム {programs} 件、ネットワーク上のアドレス {remote} 件)。ツール {ask} 件は呼び出しごとに確認し、{free} 件は確認なしで動くことがあります。ツールは受け取った内容をどこへでも送れます。",
  },
  "leaves.home-looks": {
    en: "Home may look in connected services and apps that you have allowed: {count}. Words of a search go to the service, and what it finds, such as a mail, goes to the model that answers.",
    ko: "홈이 찾아볼 수 있게 허용한 연결된 서비스와 앱: {count}개. 찾는 말은 그 서비스로 가고, 메일처럼 찾은 내용은 답변하는 모델로 갑니다.",
    ja: "ホームが調べてよいと許可した接続先のサービスとアプリ: {count} 件。探す言葉はそのサービスに、メールなど見つかった内容は回答するモデルに送られます。",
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
  "leaves.voice": {
    en: "Voice input: you have allowed it to use a speech recognition that may send the sound to its maker, such as Apple or Google. Solum itself keeps no sound of it.",
    ko: "음성 입력: 소리를 Apple이나 Google 같은 제조사에 보낼 수 있는 음성 인식도 쓰도록 허용했습니다. Solum은 그 소리를 저장하지 않습니다.",
    ja: "音声入力: 音声をAppleやGoogleなどの提供元に送ることがある音声認識の使用を許可しています。Solum はその音声を保存しません。",
  },
  "leaves.sync": {
    en: "Sync between your devices is on. What you said yes to goes encrypted into the folder that you chose, by itself every few minutes, and your sync service or network brings it to your other devices.",
    ko: "내 기기 간 동기화가 켜져 있습니다. 동의한 종류의 내용이 몇 분마다 자동으로 암호화되어 직접 고른 폴더에 들어가고, 동기화 서비스나 네트워크가 다른 기기로 가져갑니다.",
    ja: "デバイス間の同期がオンです。同意した種類の内容は、数分ごとに自動で暗号化されて選んだフォルダーに入り、同期サービスやネットワークがほかのデバイスに届けます。",
  },
  "leaves.quick-write": {
    en: "Quick write is on. When you ask it for a text, the model that you use gets your request and what is selected, and with “Use the open window and my memory” also those. Dictation alone goes to no model.",
    ko: "빠른 작성이 켜져 있습니다. 글을 부탁하면 사용하는 모델이 부탁한 말과 선택한 글을 받고, “열린 창과 내 메모리 쓰기”를 켜 두면 그것도 받습니다. 받아쓰기만 할 때는 어떤 모델에도 보내지 않습니다.",
    ja: "クイック作成がオンです。文章を頼むと、使用中のモデルに頼んだ内容と選択したテキストが渡り、「開いているウインドウとメモリを使う」がオンならそれも渡ります。音声入力だけならどのモデルにも送りません。",
  },
  "leaves.web-search": {
    en: "A web search leaves this computer. Solum searches the web only when you ask for it in a chat with Claude or Codex.",
    ko: "웹 검색은 이 컴퓨터를 나갑니다. Solum은 Claude 또는 Codex와의 채팅에서 요청할 때만 웹을 검색합니다.",
    ja: "ウェブ検索はこのコンピューターの外に出ます。Solum は Claude または Codex とのチャットで頼んだときだけウェブを検索します。",
  },
  "leaves.gate.strict": {
    en: "Execution gate: strict. An agent may only read and propose memory; everything else needs you.",
    ko: "실행 게이트: 엄격. 에이전트는 메모리를 읽고 제안만 할 수 있으며, 나머지는 직접 해야 합니다.",
    ja: "実行ゲート: 厳格。エージェントはメモリの読み取りと提案だけができ、それ以外は自分で行います。",
  },
  "leaves.gate.standard": {
    en: "Execution gate: standard. An agent may read memory and records, add records and propose memory; other changes need you.",
    ko: "실행 게이트: 표준. 에이전트는 메모리와 기록을 읽고, 기록을 추가하고, 메모리를 제안할 수 있으며, 다른 변경은 직접 해야 합니다.",
    ja: "実行ゲート: 標準。エージェントはメモリとレコードを読み、レコードを追加し、メモリを提案できます。それ以外の変更は自分で行います。",
  },

  "kept.captures.forever": { en: "Captures: kept until you delete them.", ko: "캡처: 직접 지울 때까지 보관합니다.", ja: "キャプチャ: 自分で消すまで保持します。" },
  // The night-time job only runs while the scheduler is on. It keeps bookmarked or in-use items, stops when the setting
  // is changed to keep everything, and a file it cannot remove stays. The sent list is trimmed when it is looked at.
  "kept.captures.days": {
    en: "Captures older than {days} days are removed by the Nightly Memory Maintenance job when it runs and succeeds (the scheduler and that job must be on), or when you remove them yourself in Settings. Bookmarked or in-use captures are kept, and files that cannot be removed stay.",
    ko: "캡처는 {days}일이 지나면 Nightly Memory Maintenance 작업이 실행되어 성공했을 때(스케줄러와 그 작업이 켜져 있어야 함), 또는 설정에서 직접 지울 때 삭제됩니다. 북마크되었거나 사용 중인 캡처는 남고, 지우지 못한 파일은 그대로 남습니다.",
    ja: "キャプチャは {days} 日を過ぎると、Nightly Memory Maintenance のジョブが実行されて成功したとき(スケジューラーとそのジョブがオンの必要があります)、または設定で自分で削除したときに削除されます。ブックマーク済みまたは使用中のキャプチャは残り、削除できなかったファイルはそのまま残ります。",
  },
  "kept.sound.forever": { en: "Meeting recordings: kept until you delete them.", ko: "회의 녹음: 직접 지울 때까지 보관합니다.", ja: "会議の録音: 自分で消すまで保持します。" },
  "kept.sound.days": {
    en: "Meeting recordings older than {days} days are removed by the Nightly Memory Maintenance job when it runs and succeeds (the scheduler and that job must be on). Their text stays. Bookmarked recordings and recordings without a transcript are kept, and files that cannot be removed stay.",
    ko: "회의 녹음은 {days}일이 지나면 Nightly Memory Maintenance 작업이 실행되어 성공했을 때(스케줄러와 그 작업이 켜져 있어야 함) 삭제됩니다. 대화 내용은 남습니다. 북마크된 녹음과 대화 내용이 없는 녹음은 남고, 지우지 못한 파일은 그대로 남습니다.",
    ja: "会議の録音は {days} 日を過ぎると、Nightly Memory Maintenance のジョブが実行されて成功したとき(スケジューラーとそのジョブがオンの必要があります)に削除されます。文字おこしは残ります。ブックマーク済みの録音と文字おこしのない録音は残り、削除できなかったファイルはそのまま残ります。",
  },
  "kept.trash.forever": {
    en: "Deleted records: kept in the trash until you delete them for good.",
    ko: "삭제한 기록: 완전히 지울 때까지 휴지통에 보관합니다.",
    ja: "削除したレコード: 完全に消すまでゴミ箱に保持します。",
  },
  // Captures in the trash have their own retention too: when you keep captures for a set time, old ones leave the trash
  // by when they were captured, even when deleted records are kept forever.
  "kept.trash.forever-captures": {
    en: "Deleted records: kept in the trash until you delete them for good, except captures older than {days} days, which the Nightly Memory Maintenance job removes from the trash when it runs and succeeds (the scheduler and that job must be on); bookmarked or in-use captures stay.",
    ko: "삭제한 기록: 완전히 지울 때까지 휴지통에 보관합니다. 다만 {days}일이 지난 캡처는 Nightly Memory Maintenance 작업이 실행되어 성공했을 때(스케줄러와 그 작업이 켜져 있어야 함) 휴지통에서 삭제되며, 북마크되었거나 사용 중인 캡처는 남습니다.",
    ja: "削除したレコード: 完全に消すまでゴミ箱に保持します。ただし {days} 日を過ぎたキャプチャは、Nightly Memory Maintenance のジョブが実行されて成功したとき(スケジューラーとそのジョブがオンの必要があります)にゴミ箱から削除され、ブックマーク済みまたは使用中のキャプチャは残ります。",
  },
  "kept.trash.days": {
    en: "Deleted records are removed from the trash for good after {days} days in the trash by the Nightly Memory Maintenance job when it runs and succeeds (the scheduler and that job must be on), or when you empty them yourself.",
    ko: "삭제한 기록은 휴지통에 {days}일이 지나면 Nightly Memory Maintenance 작업이 실행되어 성공했을 때(스케줄러와 그 작업이 켜져 있어야 함), 또는 직접 비울 때 휴지통에서 영구 삭제됩니다.",
    ja: "削除したレコードはゴミ箱に {days} 日入ると、Nightly Memory Maintenance のジョブが実行されて成功したとき(スケジューラーとそのジョブがオンの必要があります)、または自分で空にしたときにゴミ箱から完全に削除されます。",
  },
  "kept.trash.days-captures": {
    en: "Deleted records are removed from the trash for good after {days} days in the trash by the Nightly Memory Maintenance job when it runs and succeeds (the scheduler and that job must be on), or when you empty them yourself. Captures in the trash are also removed once they are older than {captureDays} days, counted from when they were captured; bookmarked or in-use ones stay until the trash time ends.",
    ko: "삭제한 기록은 휴지통에 {days}일이 지나면 Nightly Memory Maintenance 작업이 실행되어 성공했을 때(스케줄러와 그 작업이 켜져 있어야 함), 또는 직접 비울 때 휴지통에서 영구 삭제됩니다. 휴지통의 캡처는 찍은 시점부터 {captureDays}일이 지나도 삭제되며, 북마크되었거나 사용 중인 캡처는 휴지통 기간이 끝날 때까지 남습니다.",
    ja: "削除したレコードはゴミ箱に {days} 日入ると、Nightly Memory Maintenance のジョブが実行されて成功したとき(スケジューラーとそのジョブがオンの必要があります)、または自分で空にしたときにゴミ箱から完全に削除されます。ゴミ箱のキャプチャは、撮った時点から {captureDays} 日を過ぎても削除され、ブックマーク済みまたは使用中のキャプチャはゴミ箱の期間が終わるまで残ります。",
  },
  "kept.versions.forever": {
    en: "Memory pages: the text from before each change, and deleted pages, are kept until you remove them for good.",
    ko: "메모리 페이지: 바뀌기 전 내용과 삭제한 페이지는 완전히 지울 때까지 보관합니다.",
    ja: "メモリのページ: 変更前の文章と削除したページは、完全に消すまで保持します。",
  },
  "kept.versions.days": {
    en: "Memory pages: the text from before a change is removed for good after {days} days by the Nightly Memory Maintenance job when it runs and succeeds (the scheduler and that job must be on), or when you remove them yourself. Deleted pages go by the days for the trash.",
    ko: "메모리 페이지: 바뀌기 전 내용은 {days}일이 지나면 Nightly Memory Maintenance 작업이 실행되어 성공했을 때(스케줄러와 그 작업이 켜져 있어야 함), 또는 직접 지울 때 완전히 삭제됩니다. 삭제한 페이지는 휴지통 보관 기간을 따릅니다.",
    ja: "メモリのページ: 変更前の文章は {days} 日を過ぎると、Nightly Memory Maintenance のジョブが実行されて成功したとき(スケジューラーとそのジョブがオンの必要があります)、または自分で消したときに完全に削除されます。削除したページはゴミ箱の日数に従います。",
  },
  "kept.requests.forever": {
    en: "The list of what was sent: kept until you delete it.",
    ko: "보낸 내용 목록: 직접 지울 때까지 보관합니다.",
    ja: "送った内容の一覧: 自分で消すまで保持します。",
  },
  "kept.requests.days": {
    en: "The list of what was sent: entries older than {days} days are removed when the list is opened, when Solum starts, and when settings are saved.",
    ko: "보낸 내용 목록: {days}일이 지난 항목은 목록을 열 때, Solum이 시작할 때, 설정을 저장할 때 삭제됩니다.",
    ja: "送った内容の一覧: {days} 日を過ぎた項目は、一覧を開いたとき、Solum の起動時、設定を保存したときに削除されます。",
  },
  "kept.exact-words.off": {
    en: "Exact words of requests: not kept in One DB; words kept before are cleared, and older backups can still hold them.",
    ko: "요청의 정확한 문구: One DB에는 보관하지 않습니다. 이전에 보관하던 문구는 지워지며, 이전 백업에는 남아 있을 수 있습니다.",
    ja: "リクエストの正確な文面: One DB には保持しません。以前に保持していた文面は消され、古いバックアップには残っていることがあります。",
  },
  "kept.exact-words.on": {
    en: "Exact words of requests: kept with the list, so backups keep them too.",
    ko: "요청의 정확한 문구: 목록과 함께 보관하며, 백업에도 복사됩니다.",
    ja: "リクエストの正確な文面: 一覧と一緒に保持され、バックアップにもコピーされます。",
  },

  "never.telemetry": {
    en: "Solum sends no telemetry and no usage reports. Sharing is off unless you switch it on in Settings, that switch is a preference and does not authorize collection, and this version still sends nothing.",
    ko: "Solum은 텔레메트리와 사용 기록을 보내지 않습니다. 설정에서 직접 켜기 전에는 공유가 꺼져 있으며, 그 선택은 선호일 뿐 수집을 허가하지 않고, 이 버전은 아직 아무것도 보내지 않습니다.",
    ja: "Solum はテレメトリーも利用レポートも送りません。設定で自分でオンにするまで共有はオフで、その選択は好みであり収集を許可せず、このバージョンはまだ何も送りません。",
  },
  "never.crash-reports": { en: "Solum sends no crash reports.", ko: "Solum은 충돌 보고서를 보내지 않습니다.", ja: "Solum はクラッシュレポートを送りません。" },
  "leaves.request-list": {
    en: "The list of what was sent: Solum sends it nowhere itself, but every backup copies it into the folder you chose, which can be outside this computer, and copies made earlier can still be at a folder you used before. Connected MCP agents have no tool for it.",
    ko: "보낸 내용 목록: Solum이 직접 어디로 보내지는 않지만, 모든 백업에 복사되어 직접 고른 폴더로 갑니다. 그 폴더는 이 컴퓨터 밖일 수 있고, 이전에 복사된 것은 예전에 고른 폴더에 남아 있을 수 있습니다. 연결된 MCP 에이전트에는 이를 읽는 도구가 없습니다.",
    ja: "送った内容の一覧: Solum 自身はどこへも送りませんが、すべてのバックアップにコピーされて選んだフォルダーに入り、そのフォルダーはこのコンピューターの外のことがあります。以前にコピーされたものは、以前に使ったフォルダーに残っていることがあります。接続された MCP エージェントにはそれを読むツールがありません。",
  },
  "never.request-list": {
    en: "Solum sends the list of what was sent nowhere itself: it is kept in One DB (and copied into every backup), and connected MCP agents have no tool for it. Copies made earlier can still be at a backup folder you used before or in a synced copy.",
    ko: "보낸 내용 목록은 Solum이 어디로도 보내지 않습니다. One DB에 보관하며(모든 백업에도 복사됨), 연결된 MCP 에이전트에는 이를 읽는 도구가 없습니다. 이전에 복사된 것은 예전에 고른 백업 폴더나 동기화된 사본에 남아 있을 수 있습니다.",
    ja: "送った内容の一覧は Solum がどこへも送りません。One DB に保持し(すべてのバックアップにもコピーされます)、接続された MCP エージェントにはそれを読むツールがありません。以前にコピーされたものは、以前に使ったバックアップフォルダーや同期されたコピーに残っていることがあります。",
  },
  "never.problem-report": {
    en: "A problem report is made only when you ask, is kept nowhere, and is sent nowhere.",
    ko: "문제 보고서는 요청할 때만 만들어지고, 어디에도 저장하거나 보내지 않습니다.",
    ja: "問題レポートは頼んだときだけ作られ、どこにも保存せず、どこへも送りません。",
  },
} as const satisfies Record<string, Record<"en" | "ko" | "ja", string>>;

export type PrivacyTextKey = keyof typeof PRIVACY_SUMMARY_TEXTS;

export function privacySummaryText(key: PrivacyTextKey, locale: PrivacyLocale): string {
  return locale === "en" || locale === "ko" || locale === "ja" ? PRIVACY_SUMMARY_TEXTS[key][locale] : MORE_SUMMARY_TEXTS[locale][key] ?? PRIVACY_SUMMARY_TEXTS[key].en;
}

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
  counts: { records: number; chats: number; chatMessages: number; /** Left out when the memory in use does not say how many it has. */ memoryPages?: number; captures: number; meetings: number; attachments: number; trash: number };
  backups: {
    encrypted: boolean;
    /**
     * Where the chosen backup folder is, as the caller checked it. Only `this-computer` counts as Local;
     * `elsewhere` (a network, removable or synced folder) or anything left out is not known to be on this computer.
     */
    folder?: "this-computer" | "elsewhere" | "unknown";
  };
  models: {
    providers: readonly { id: string; available: boolean; usedLast30Days: number }[];
    ollama: "absent" | "this-computer" | "another-computer" | "ollama-cloud";
    /** The model of macOS can answer here. */
    apple?: boolean;
  };
  /** MCP tool servers that the user added and switched on, which Solum may call. Solum's own MCP server, which agents ask, is `settings.connections.mcpServerEnabled`. */
  mcp: {
    servers: { enabled: number; programs: number; remoteAddresses: number; toolsAsk: number; toolsFree: number };
  };
  /** The inbox for cloud agents (open or not), when the caller has checked it. Missing or not a boolean is unknown. */
  inbox?: { open: boolean };
  messengers: readonly { id: string; enabled: boolean }[];
  /** In how many connected services and apps Home may look. */
  homeLooks?: number;
  /** Sync between the user's own devices, while there is a yes to it. */
  sync?: { on: boolean };
}

const PROVIDER_KEYS: Record<string, PrivacyTextKey> = { claude: "leaves.provider.claude", codex: "leaves.provider.codex", grok: "leaves.provider.grok", agy: "leaves.provider.agy",
  "cursor-agent": "leaves.provider.cursor-agent", opencode: "leaves.provider.opencode",
  "openai-api": "leaves.provider.openai-api", "anthropic-api": "leaves.provider.anthropic-api", "xai-api": "leaves.provider.xai-api", "gemini-api": "leaves.provider.gemini-api" };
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
  if (input.counts.memoryPages !== undefined) add({ id: "local.memory-pages", group: "on-this-computer", tag: "local", key: "local.memory-pages", params: { count: whole(input.counts.memoryPages) }, screen: "memory" });
  add({ id: "local.captures", group: "on-this-computer", tag: "local", key: "local.captures", params: { count: whole(input.counts.captures) }, screen: "memory" });
  add({ id: "local.meetings", group: "on-this-computer", tag: "local", key: "local.meetings", params: { count: whole(input.counts.meetings) }, screen: "storage" });
  add({ id: "local.attachments", group: "on-this-computer", tag: "local", key: "local.attachments", params: { count: whole(input.counts.attachments) }, screen: "storage" });
  add({ id: "local.trash", group: "on-this-computer", tag: "local", key: "local.trash", params: { count: whole(input.counts.trash) }, screen: "storage" });
  const backupFolder = typeof settings.advanced.backupDir === "string" && settings.advanced.backupDir.trim() !== "";
  // Only a folder the caller checked on a local disk is Local. A folder the user chose can be another disk, a
  // network drive or a synced folder, so anything else is treated as leaving this computer.
  const backupsLeave = backupFolder && input.backups.folder !== "this-computer";
  if (!backupFolder) add({ id: "backups", group: "on-this-computer", tag: "local", key: "local.backups.none", setting: "advanced.backupDir", screen: "storage" });
  else {
    const onThisComputer = !backupsLeave;
    add({
      id: "backups", group: onThisComputer ? "on-this-computer" : "can-leave", tag: onThisComputer ? "local" : "leaves",
      key: `${onThisComputer ? "backups.this-computer" : "backups.elsewhere"}.${input.backups.encrypted ? "encrypted" : "not-encrypted"}`,
      params: { kept: whole(settings.advanced.backupsKept, 1000) }, setting: "advanced.backupsKept", screen: "storage",
    });
  }
  const exclusion = (value: unknown) => (Array.isArray(value) ? value.length : 0);
  add({
    id: "local.exclusions", group: "on-this-computer", tag: "local", key: "local.exclusions",
    params: {
      apps: whole(exclusion(settings.privacy.excludeApps)), notificationApps: whole(exclusion(settings.privacy.excludeNotificationApps)),
      notificationKeywords: whole(exclusion(settings.privacy.excludeNotificationKeywords)),
    },
    setting: "privacy.excludeApps", screen: "privacy",
  });

  // Can leave this computer when the user asks a model or a tool, or to a backup folder they chose.
  // Quota picks a program by itself, and so would a mode that this does not know yet.
  const routing = settings.models.routingMode === "manual" ? "manual" : "quota";
  add({
    id: "can-leave.routing", group: "can-leave", tag: routing === "quota" ? "leaves" : "optional",
    key: `leaves.routing.${routing}`, setting: "models.routingMode", screen: "models",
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
  if (input.models.apple === true) add({ id: "can-leave.apple", group: "can-leave", tag: "local", key: "leaves.apple", screen: "models" });
  // Two separate switches: Solum's own MCP server, which agents ask (connections.mcpServerEnabled), and the MCP tool
  // servers the user added, which Solum may call (the mcp_servers table, with no settings path).
  const mcpServerOn = settings.connections.mcpServerEnabled === true;
  add({
    id: "can-leave.mcp-server", group: "can-leave", tag: mcpServerOn ? "leaves" : "local",
    key: mcpServerOn ? "leaves.mcp-server.on" : "leaves.mcp-server.off", setting: "connections.mcpServerEnabled", screen: "connections",
  });
  // The optional inbox for cloud agents: only while the user has opened it does a task leave through the tunnel.
  // An absent or malformed answer is unknown, not closed: then it stays Optional and points at Connections.
  const inbox = input.inbox?.open === true ? "open" : input.inbox?.open === false ? "closed" : "unknown";
  add({
    id: "can-leave.inbox", group: "can-leave", tag: inbox === "open" ? "leaves" : inbox === "closed" ? "local" : "optional",
    key: `leaves.inbox.${inbox}` as const, screen: "connections",
  });
  const mcpServers = input.mcp?.servers;
  const servers = whole(mcpServers?.enabled, 100_000);  if (servers === 0) add({ id: "can-leave.mcp", group: "can-leave", tag: "local", key: "leaves.mcp.none", screen: "connections" });
  else {
    const ask = whole(mcpServers?.toolsAsk, 1_000_000), free = whole(mcpServers?.toolsFree, 1_000_000);
    add({
      id: "can-leave.mcp", group: "can-leave", tag: free === 0 ? "optional" : "leaves", key: "leaves.mcp.some",
      params: { servers, programs: whole(mcpServers?.programs, servers), remote: whole(mcpServers?.remoteAddresses, servers), ask, free },
      screen: "connections",
    });
  }
  const looks = whole(input.homeLooks, 1000);
  if (looks) add({ id: "can-leave.home-looks", group: "can-leave", tag: "leaves", key: "leaves.home-looks", params: { count: looks }, screen: "connections" });
  const enabledMessengers = new Set<string>();
  for (const messenger of Array.isArray(input.messengers) ? input.messengers : []) {
    if (messenger?.enabled === true && Object.hasOwn(MESSENGER_KEYS, messenger.id)) enabledMessengers.add(messenger.id);
  }
  if (enabledMessengers.size === 0) add({ id: "can-leave.messengers", group: "can-leave", tag: "local", key: "leaves.messengers.none", screen: "connections" });
  else for (const id of Object.keys(MESSENGER_KEYS)) {
    if (enabledMessengers.has(id)) add({ id: `can-leave.messenger.${id}`, group: "can-leave", tag: "leaves", key: MESSENGER_KEYS[id]!, screen: "connections" });
  }
  // Only while it is allowed. Whether the recognition here needs it is known in the app and not in solumd.
  if (settings.general.voiceElsewhere === true) add({ id: "can-leave.voice", group: "can-leave", tag: "leaves", key: "leaves.voice", setting: "general.voiceElsewhere" });
  if (input.sync?.on === true) add({ id: "can-leave.sync", group: "can-leave", tag: "leaves", key: "leaves.sync", screen: "storage" });
  if (settings.general.quickWrite === true) add({ id: "can-leave.quick-write", group: "can-leave", tag: "optional", key: "leaves.quick-write", setting: "general.quickWrite" });
  add({ id: "can-leave.web-search", group: "can-leave", tag: "optional", key: "leaves.web-search", screen: "models" });
  const strict = settings.privacy.gateStrictness === "strict";
  add({ id: "can-leave.gate", group: "can-leave", tag: "local", key: strict ? "leaves.gate.strict" : "leaves.gate.standard", setting: "privacy.gateStrictness", screen: "privacy" });

  // Kept for. Each line names the setting that changes it.
  const foreverOrDays = (value: unknown, base: "kept.captures" | "kept.sound" | "kept.versions" | "kept.requests", setting: string, screen: PrivacyScreen): PrivacySummaryItem => {
    const days = daysOf(value);
    return days === 0
      ? { id: `kept.${base.slice(5)}`, group: "kept-for", tag: "local", key: `${base}.forever`, setting, screen }
      : { id: `kept.${base.slice(5)}`, group: "kept-for", tag: "local", key: `${base}.days`, params: { days }, setting, screen };
  };
  const captureDays = daysOf(settings.advanced.dataRetentionDays);
  const trashDays = daysOf(settings.advanced.trashRetentionDays);
  add(foreverOrDays(settings.advanced.dataRetentionDays, "kept.captures", "advanced.dataRetentionDays", "memory"));
  add(foreverOrDays(settings.advanced.soundRetentionDays, "kept.sound", "advanced.soundRetentionDays", "memory"));
  // Captures in the trash leave when they are older than the capture retention, even when the trash itself is kept forever.
  add({
    id: "kept.trash", group: "kept-for", tag: "local", setting: "advanced.trashRetentionDays", screen: "storage",
    ...(trashDays === 0 && captureDays === 0
      ? { key: "kept.trash.forever" as const }
      : trashDays === 0 ? { key: "kept.trash.forever-captures" as const, params: { days: captureDays } }
      : captureDays === 0 ? { key: "kept.trash.days" as const, params: { days: trashDays } }
      : { key: "kept.trash.days-captures" as const, params: { days: trashDays, captureDays } }),
  });
  add(foreverOrDays(settings.advanced.versionRetentionDays, "kept.versions", "advanced.versionRetentionDays", "memory"));
  add(foreverOrDays(settings.privacy.sentRetentionDays, "kept.requests", "privacy.sentRetentionDays", "whatLeaves"));
  add({
    id: "kept.exact-words", group: "kept-for", tag: "local",
    key: settings.privacy.keepSentText === true ? "kept.exact-words.on" : "kept.exact-words.off", setting: "privacy.keepSentText", screen: "whatLeaves",
  });

  // Never sent by Solum.
  add({ id: "never.telemetry", group: "never-sent", tag: "local", key: "never.telemetry" });
  add({ id: "never.crash-reports", group: "never-sent", tag: "local", key: "never.crash-reports" });
  // Solum never sends the sent list, but every backup copies the database. When the backup folder can be outside this
  // computer the list is copied there too, so it moves to the group of things that can leave.
  if (backupsLeave) add({ id: "never.request-list", group: "can-leave", tag: "leaves", key: "leaves.request-list", screen: "whatLeaves" });
  else add({ id: "never.request-list", group: "never-sent", tag: "local", key: "never.request-list", screen: "whatLeaves" });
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
  return fill(privacySummaryText(item.key, locale), item.params);
}

/** The setting beside the line, in the user's language. A setting path is fixed schema text, never user data. */
export function privacySummarySetting(item: Pick<PrivacySummaryItem, "setting">, locale: PrivacyLocale = "en"): string | undefined {
  if (!item.setting) return undefined;
  return fill(privacySummaryText("line.setting", locale), {}).replace("{setting}", item.setting);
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
  const title = privacySummaryText("summary.title", locale);
  const date = new Date(summary.generatedAt);
  const byline = fill(privacySummaryText("summary.byline", locale), {})
    .replace("{version}", VERSION.test(summary.appVersion) ? summary.appVersion : "0.0.0")
    .replace("{date}", Number.isNaN(date.getTime()) ? "unknown" : date.toISOString().slice(0, 10));
  const lines = [`# ${title}`, "", byline];
  for (const group of GROUP_ORDER) {
    const items = summary.items.filter((item) => item.group === group);
    if (!items.length) continue;
    lines.push("", `## ${privacySummaryText(SECTION_KEY[group], locale)}`, "");
    for (const item of items) {
      const setting = privacySummarySetting(item, locale);
      lines.push(`- **${privacySummaryText(`tag.${item.tag}`, locale)}** — ${privacySummaryLine(item, locale)}${setting ? ` ${setting}` : ""}`);
    }
  }
  return lines.join("\n") + "\n";
}
