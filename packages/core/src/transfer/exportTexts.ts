import type { Language } from "../languages.js";

/** What an export of everything has in words of Solum. It is read without Solum, so it cannot use the texts of the app. */
export interface ExportWords {
  you: string;
  files: string;
  sources: string;
  tools: string;
  /** Below an answer that was stopped or broke off. */
  unfinished: string;
  readme(facts: { date: string; elsewhere: string[] }): string;
}

export const EXPORT_WORDS: Record<Language, ExportWords> = {
  en: {
    you: "You", files: "Files", sources: "Sources", tools: "Tools", unfinished: "This answer is not complete.",
    readme: ({ date, elsewhere }) => `# Everything from Solum, ${date}

This folder is not encrypted. Anyone who can open it can read all of it.

You can read it without Solum: text is Markdown, everything else is JSON, and your files are as they were.

- \`notes/records\`: every note, task, event, project and meeting, each with its fields at the top. The summary and the transcript of a meeting are in its text. Files and recordings are in \`notes/attachments\`.
- \`chats\`: every chat.
- \`memory\`: the pages of your memories.
- \`files\`: files of captures, of chats and of what is in the trash.
- \`data\`: everything as JSON. A list has one entry in each line. IDs lead from one file to another.
- \`manifest.json\`: every file with its size and its SHA-256, and what is not here and why.

In \`data\` there are, among others: \`records\` (also captures), \`record-links\`, \`record-history\`, \`trash\`, \`attachments\` (which file belongs to what), \`chats\`, \`chat-messages\`, \`meetings\`, \`settings\`, \`rules\`, \`saved-views\`, \`jobs\`, \`job-runs\`, \`usage\`, \`audit-log\` and \`what-left-this-computer\`.

To bring your notes back into Solum, import the folder \`notes\` in One DB. For all of a workspace, use a backup.

Not here: passwords, tokens and keys of messengers and tool servers, and those addresses and commands of tool servers that can hold one. Connect them again. Nor is the locked key of encrypted backups: each of them has its own. What you have allowed tools, skills, connectors and agents is not here either: a yes counts only in the workspace where you gave it.${elsewhere.length ? `

These memory folders are elsewhere and were not copied:

${elsewhere.join("\n")}` : ""}
`,
  },
  ko: {
    you: "나", files: "파일", sources: "출처", tools: "도구", unfinished: "완성되지 않은 답변입니다.",
    readme: ({ date, elsewhere }) => `# Solum에서 내보낸 모든 데이터, ${date}

이 폴더는 암호화되어 있지 않습니다. 열 수 있는 사람은 모두 내용을 읽을 수 있습니다.

Solum 없이도 읽을 수 있습니다. 글은 Markdown, 나머지는 JSON이고, 파일은 원본 그대로입니다.

- \`notes/records\`: 모든 메모, 작업, 일정, 프로젝트, 회의입니다. 각 파일의 맨 위에 항목이 있습니다. 회의의 요약과 대화 내용은 본문에 있습니다. 파일과 녹음은 \`notes/attachments\`에 있습니다.
- \`chats\`: 모든 채팅입니다.
- \`memory\`: 메모리의 페이지입니다.
- \`files\`: 캡처, 채팅, 휴지통에 있는 항목의 파일입니다.
- \`data\`: 모든 내용을 JSON으로 담았습니다. 목록은 한 줄에 항목이 하나씩 있고, ID로 파일끼리 이어집니다.
- \`manifest.json\`: 모든 파일의 크기와 SHA-256, 그리고 여기에 없는 것과 그 이유입니다.

\`data\`에는 \`records\`(캡처 포함), \`record-links\`, \`record-history\`, \`trash\`, \`attachments\`(어느 파일이 어디에 속하는지), \`chats\`, \`chat-messages\`, \`meetings\`, \`settings\`, \`rules\`, \`saved-views\`, \`jobs\`, \`job-runs\`, \`usage\`, \`audit-log\`, \`what-left-this-computer\` 등이 있습니다.

메모를 Solum으로 다시 가져오려면 One DB에서 \`notes\` 폴더를 가져오십시오. 작업 공간 전체를 옮기려면 백업을 사용하십시오.

여기에 없는 것: 메신저와 도구 서버의 비밀번호, 토큰, 키, 그리고 그런 값이 들어 있을 수 있는 도구 서버의 주소와 명령입니다. 다시 연결하십시오. 암호화된 백업의 잠긴 키도 여기에 없습니다. 백업마다 자체 키가 들어 있습니다. 도구, 스킬, 커넥터, 에이전트에 허용한 내용도 없습니다. 허용은 허용한 작업 공간에서만 유효합니다.${elsewhere.length ? `

다음 메모리 폴더는 다른 곳에 있어서 복사하지 않았습니다.

${elsewhere.join("\n")}` : ""}
`,
  },
  ja: {
    you: "自分", files: "ファイル", sources: "出典", tools: "ツール", unfinished: "この回答は完成していません。",
    readme: ({ date, elsewhere }) => `# Solum から書き出したすべてのデータ、${date}

このフォルダは暗号化されていません。開ける人は誰でも中身を読めます。

Solum がなくても読めます。文章は Markdown、それ以外は JSON で、ファイルは元のままです。

- \`notes/records\`: すべてのノート、タスク、予定、プロジェクト、会議です。各ファイルの先頭に項目があります。会議の要約と文字起こしは本文にあります。ファイルと録音は \`notes/attachments\` にあります。
- \`chats\`: すべてのチャットです。
- \`memory\`: メモリのページです。
- \`files\`: キャプチャ、チャット、ゴミ箱にある項目のファイルです。
- \`data\`: すべての内容を JSON にしたものです。一覧は 1 行に 1 件で、ID でファイル同士がつながります。
- \`manifest.json\`: すべてのファイルのサイズと SHA-256、ここにないものとその理由です。

\`data\` には \`records\`（キャプチャを含む）、\`record-links\`、\`record-history\`、\`trash\`、\`attachments\`（どのファイルが何のものか）、\`chats\`、\`chat-messages\`、\`meetings\`、\`settings\`、\`rules\`、\`saved-views\`、\`jobs\`、\`job-runs\`、\`usage\`、\`audit-log\`、\`what-left-this-computer\` などがあります。

ノートを Solum に戻すには、One DB で \`notes\` フォルダを読み込んでください。ワークスペース全体を移すにはバックアップを使ってください。

ここにないもの: メッセンジャーとツールサーバーのパスワード、トークン、キー、およびそれらを含む可能性のあるツールサーバーのアドレスとコマンドです。もう一度接続してください。暗号化されたバックアップのロックされた鍵もここにはありません。鍵はそれぞれのバックアップに入っています。ツール、スキル、コネクタ、エージェントに許可した内容もありません。許可は、許可したワークスペースでだけ有効です。${elsewhere.length ? `

次のメモリフォルダは別の場所にあるため、コピーしていません。

${elsewhere.join("\n")}` : ""}
`,
  },
};
