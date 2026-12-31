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
  "zh-Hans": {
    you: "我", files: "文件", sources: "来源", tools: "工具", unfinished: "这个回答不完整。",
    readme: ({ date, elsewhere }) => `# 从 Solum 导出的全部数据，${date}

这个文件夹没有加密。能打开它的人都能读到全部内容。

没有 Solum 也能阅读：文字是 Markdown，其他内容是 JSON，你的文件保持原样。

- \`notes/records\`：所有笔记、任务、日程、项目和会议，每个文件的开头是它的字段。会议的摘要和文字稿在正文里。文件和录音在 \`notes/attachments\` 里。
- \`chats\`：所有对话。
- \`memory\`：各个记忆的页面。
- \`files\`：截屏、对话和废纸篓中项目的文件。
- \`data\`：全部内容的 JSON。列表每行一条，文件之间用 ID 相互对应。
- \`manifest.json\`：每个文件的大小和 SHA-256，以及哪些内容不在这里、原因是什么。

\`data\` 里有 \`records\`（也包括截屏）、\`record-links\`、\`record-history\`、\`trash\`、\`attachments\`（哪个文件属于哪一项）、\`chats\`、\`chat-messages\`、\`meetings\`、\`settings\`、\`rules\`、\`saved-views\`、\`jobs\`、\`job-runs\`、\`usage\`、\`audit-log\`、\`what-left-this-computer\` 等。

要把笔记带回 Solum，请在 One DB 中导入 \`notes\` 文件夹。要转移整个工作区，请使用备份。

不在这里的内容：通讯 App 和工具服务器的密码、令牌和密钥，以及可能含有这些内容的工具服务器地址和命令。请重新连接它们。加密备份的已锁定密钥也不在这里，每个备份都带有自己的密钥。你给工具、技能、连接器和智能体的许可也不在这里：许可只在你给出它的工作区有效。${elsewhere.length ? `

以下记忆文件夹在别的位置，没有复制：

${elsewhere.join("\n")}` : ""}
`,
  },
  "zh-Hant": {
    you: "我", files: "檔案", sources: "來源", tools: "工具", unfinished: "這個回答不完整。",
    readme: ({ date, elsewhere }) => `# 從 Solum 匯出的所有資料，${date}

這個資料夾沒有加密。能打開它的人都能讀到全部內容。

沒有 Solum 也能閱讀：文字是 Markdown，其他內容是 JSON，你的檔案保持原樣。

- \`notes/records\`：所有筆記、任務、行程、專案和會議，每個檔案的開頭是它的欄位。會議的摘要和逐字稿在內文裡。檔案和錄音在 \`notes/attachments\` 裡。
- \`chats\`：所有對話。
- \`memory\`：各個記憶的頁面。
- \`files\`：擷取畫面、對話和垃圾桶中項目的檔案。
- \`data\`：全部內容的 JSON。清單每行一筆，檔案之間以 ID 互相對應。
- \`manifest.json\`：每個檔案的大小和 SHA-256，以及哪些內容不在這裡、原因是什麼。

\`data\` 裡有 \`records\`（也包括擷取畫面）、\`record-links\`、\`record-history\`、\`trash\`、\`attachments\`（哪個檔案屬於哪一項）、\`chats\`、\`chat-messages\`、\`meetings\`、\`settings\`、\`rules\`、\`saved-views\`、\`jobs\`、\`job-runs\`、\`usage\`、\`audit-log\`、\`what-left-this-computer\` 等。

要把筆記帶回 Solum，請在 One DB 匯入 \`notes\` 資料夾。要轉移整個工作區，請使用備份。

不在這裡的內容：通訊軟體和工具伺服器的密碼、權杖和金鑰，以及可能含有這些內容的工具伺服器位址和指令。請重新連接。加密備份的已鎖定金鑰也不在這裡，每個備份都有自己的金鑰。你給工具、技能、連接器和代理程式的許可也不在這裡：許可只在你給予的工作區有效。${elsewhere.length ? `

以下記憶資料夾在別的位置，沒有複製：

${elsewhere.join("\n")}` : ""}
`,
  },
  es: {
    you: "Tú", files: "Archivos", sources: "Fuentes", tools: "Herramientas", unfinished: "Esta respuesta no está completa.",
    readme: ({ date, elsewhere }) => `# Todo lo que hay en Solum, ${date}

Esta carpeta no está cifrada. Cualquiera que pueda abrirla puede leerlo todo.

Puedes leerla sin Solum: los textos son Markdown, todo lo demás es JSON y tus archivos están tal como eran.

- \`notes/records\`: todas las notas, tareas, eventos, proyectos y reuniones, cada una con sus campos al principio. El resumen y la transcripción de una reunión están en su texto. Los archivos y las grabaciones están en \`notes/attachments\`.
- \`chats\`: todos los chats.
- \`memory\`: las páginas de tus memorias.
- \`files\`: los archivos de las capturas, de los chats y de lo que hay en la papelera.
- \`data\`: todo en JSON. Cada línea de una lista es una entrada. Los ID llevan de un archivo a otro.
- \`manifest.json\`: todos los archivos con su tamaño y su SHA-256, y lo que no está aquí y por qué.

En \`data\` están, entre otros: \`records\` (también las capturas), \`record-links\`, \`record-history\`, \`trash\`, \`attachments\` (qué archivo pertenece a qué), \`chats\`, \`chat-messages\`, \`meetings\`, \`settings\`, \`rules\`, \`saved-views\`, \`jobs\`, \`job-runs\`, \`usage\`, \`audit-log\` y \`what-left-this-computer\`.

Para volver a llevar tus notas a Solum, importa la carpeta \`notes\` en One DB. Para un espacio de trabajo completo, usa una copia de seguridad.

No están aquí: las contraseñas, los tokens y las claves de las apps de mensajería y de los servidores de herramientas, ni las direcciones y los comandos de servidores de herramientas que puedan contenerlos. Vuelve a conectarlos. Tampoco está la clave bloqueada de las copias de seguridad cifradas: cada una lleva la suya. Tampoco está lo que has permitido a herramientas, habilidades, conectores y agentes: un permiso solo vale en el espacio de trabajo donde lo diste.${elsewhere.length ? `

Estas carpetas de memoria están en otro lugar y no se copiaron:

${elsewhere.join("\n")}` : ""}
`,
  },
  "pt-BR": {
    you: "Você", files: "Arquivos", sources: "Fontes", tools: "Ferramentas", unfinished: "Esta resposta não está completa.",
    readme: ({ date, elsewhere }) => `# Tudo do Solum, ${date}

Esta pasta não está criptografada. Quem conseguir abri-la pode ler tudo.

Você pode ler sem o Solum: os textos são Markdown, todo o resto é JSON e seus arquivos estão como eram.

- \`notes/records\`: todas as notas, tarefas, eventos, projetos e reuniões, cada um com seus campos no início. O resumo e a transcrição de uma reunião estão no texto dela. Os arquivos e as gravações estão em \`notes/attachments\`.
- \`chats\`: todos os chats.
- \`memory\`: as páginas das suas memórias.
- \`files\`: os arquivos das capturas, dos chats e do que está na Lixeira.
- \`data\`: tudo em JSON. Cada linha de uma lista é um item. Os IDs levam de um arquivo a outro.
- \`manifest.json\`: todos os arquivos com tamanho e SHA-256, e o que não está aqui e por quê.

Em \`data\` estão, entre outros: \`records\` (também as capturas), \`record-links\`, \`record-history\`, \`trash\`, \`attachments\` (qual arquivo pertence a quê), \`chats\`, \`chat-messages\`, \`meetings\`, \`settings\`, \`rules\`, \`saved-views\`, \`jobs\`, \`job-runs\`, \`usage\`, \`audit-log\` e \`what-left-this-computer\`.

Para trazer suas notas de volta ao Solum, importe a pasta \`notes\` no One DB. Para um espaço de trabalho inteiro, use um backup.

Não estão aqui: as senhas, os tokens e as chaves dos apps de mensagens e dos servidores de ferramentas, nem os endereços e comandos de servidores de ferramentas que possam conter um deles. Conecte-os de novo. A chave bloqueada dos backups criptografados também não está: cada um tem a sua. O que você permitiu a ferramentas, habilidades, conectores e agentes também não está aqui: uma permissão só vale no espaço de trabalho em que você a deu.${elsewhere.length ? `

Estas pastas de memória ficam em outro lugar e não foram copiadas:

${elsewhere.join("\n")}` : ""}
`,
  },
  fr: {
    you: "Vous", files: "Fichiers", sources: "Sources", tools: "Outils", unfinished: "Cette réponse n’est pas complète.",
    readme: ({ date, elsewhere }) => `# Tout le contenu de Solum, ${date}

Ce dossier n’est pas chiffré. Toute personne qui peut l’ouvrir peut tout lire.

Vous pouvez le lire sans Solum : les textes sont en Markdown, tout le reste est en JSON et vos fichiers sont restés tels quels.

- \`notes/records\` : toutes les notes, tâches, événements, projets et réunions, avec leurs champs au début. Le résumé et la transcription d’une réunion sont dans son texte. Les fichiers et les enregistrements sont dans \`notes/attachments\`.
- \`chats\` : toutes les conversations.
- \`memory\` : les pages de vos mémoires.
- \`files\` : les fichiers des captures, des conversations et de ce qui est dans la corbeille.
- \`data\` : tout le contenu en JSON. Chaque ligne d’une liste est une entrée. Les identifiants mènent d’un fichier à l’autre.
- \`manifest.json\` : chaque fichier avec sa taille et son SHA-256, et ce qui n’est pas ici et pourquoi.

Dans \`data\` se trouvent notamment : \`records\` (avec les captures), \`record-links\`, \`record-history\`, \`trash\`, \`attachments\` (quel fichier appartient à quoi), \`chats\`, \`chat-messages\`, \`meetings\`, \`settings\`, \`rules\`, \`saved-views\`, \`jobs\`, \`job-runs\`, \`usage\`, \`audit-log\` et \`what-left-this-computer\`.

Pour remettre vos notes dans Solum, importez le dossier \`notes\` dans One DB. Pour un espace de travail entier, utilisez une sauvegarde.

Ne sont pas ici : les mots de passe, jetons et clés des messageries et des serveurs d’outils, ni les adresses et commandes de serveurs d’outils qui peuvent en contenir. Reconnectez-les. La clé verrouillée des sauvegardes chiffrées n’y est pas non plus : chacune a la sienne. Ce que vous avez autorisé aux outils, compétences, connecteurs et agents n’y est pas non plus : une autorisation ne vaut que dans l’espace de travail où vous l’avez donnée.${elsewhere.length ? `

Ces dossiers de mémoire se trouvent ailleurs et n’ont pas été copiés :

${elsewhere.join("\n")}` : ""}
`,
  },
  de: {
    you: "Du", files: "Dateien", sources: "Quellen", tools: "Werkzeuge", unfinished: "Diese Antwort ist nicht vollständig.",
    readme: ({ date, elsewhere }) => `# Alles aus Solum, ${date}

Dieser Ordner ist nicht verschlüsselt. Wer ihn öffnen kann, kann alles darin lesen.

Du kannst ihn ohne Solum lesen: Texte sind Markdown, alles andere ist JSON, und deine Dateien sind so, wie sie waren.

- \`notes/records\`: alle Notizen, Aufgaben, Termine, Projekte und Meetings, jeweils mit ihren Feldern am Anfang. Zusammenfassung und Transkript eines Meetings stehen in seinem Text. Dateien und Aufzeichnungen liegen in \`notes/attachments\`.
- \`chats\`: alle Chats.
- \`memory\`: die Seiten deiner Gedächtnisse.
- \`files\`: Dateien von Aufnahmen, aus Chats und von allem, was im Papierkorb liegt.
- \`data\`: alles als JSON. In einer Liste ist jede Zeile ein Eintrag. IDs führen von einer Datei zur anderen.
- \`manifest.json\`: alle Dateien mit Größe und SHA-256, und was hier fehlt und warum.

In \`data\` liegen unter anderem: \`records\` (auch Aufnahmen), \`record-links\`, \`record-history\`, \`trash\`, \`attachments\` (welche Datei wozu gehört), \`chats\`, \`chat-messages\`, \`meetings\`, \`settings\`, \`rules\`, \`saved-views\`, \`jobs\`, \`job-runs\`, \`usage\`, \`audit-log\` und \`what-left-this-computer\`.

Um deine Notizen zurück nach Solum zu holen, importiere den Ordner \`notes\` in One DB. Für einen ganzen Arbeitsbereich nimm ein Backup.

Nicht dabei sind Passwörter, Tokens und Schlüssel von Messengern und Werkzeugservern sowie Adressen und Befehle von Werkzeugservern, die so etwas enthalten können. Verbinde sie neu. Auch der gesperrte Schlüssel verschlüsselter Backups fehlt: Jedes Backup hat seinen eigenen. Was du Werkzeugen, Skills, Konnektoren und Agenten erlaubt hast, ist ebenfalls nicht dabei: Eine Erlaubnis gilt nur in dem Arbeitsbereich, in dem du sie gegeben hast.${elsewhere.length ? `

Diese Gedächtnisordner liegen woanders und wurden nicht kopiert:

${elsewhere.join("\n")}` : ""}
`,
  },  sv: {
    you: "Du", files: "Filer", sources: "Källor", tools: "Verktyg", unfinished: "Svaret är inte fullständigt.",
    readme: ({ date, elsewhere }) => `# Allt från Solum, ${date}

Mappen är inte krypterad. Alla som kan öppna den kan läsa allt i den.

Du kan läsa den utan Solum: texter är Markdown, allt annat är JSON och dina filer är som de var.

- \`notes/records\`: alla anteckningar, uppgifter, händelser, projekt och möten, var och en med sina fält överst. Ett mötes sammanfattning och transkription finns i dess text. Filer och inspelningar finns i \`notes/attachments\`.
- \`chats\`: alla chattar.
- \`memory\`: sidorna i dina minnen.
- \`files\`: filer från skärmbilder, från chattar och från allt som ligger i papperskorgen.
- \`data\`: allt som JSON. I en lista är varje rad en post. ID:n leder från en fil till en annan.
- \`manifest.json\`: alla filer med storlek och SHA-256, och vad som saknas här och varför.

I \`data\` finns bland annat: \`records\` (även skärmbilder), \`record-links\`, \`record-history\`, \`trash\`, \`attachments\` (vilken fil som hör till vad), \`chats\`, \`chat-messages\`, \`meetings\`, \`settings\`, \`rules\`, \`saved-views\`, \`jobs\`, \`job-runs\`, \`usage\`, \`audit-log\` och \`what-left-this-computer\`.

För att få tillbaka dina anteckningar till Solum importerar du mappen \`notes\` till One DB. För en hel arbetsyta använder du en säkerhetskopia.

Lösenord, token och nycklar till meddelandetjänster och verktygsservrar finns inte med, och inte heller verktygsservrarnas adresser och kommandon, som kan innehålla sådant. Anslut dem igen. Den låsta nyckeln till krypterade säkerhetskopior saknas också: varje säkerhetskopia har sin egen. Det du har tillåtit verktyg, färdigheter, kopplingar och agenter finns inte heller med: ett tillstånd gäller bara i arbetsytan där du gav det.${elsewhere.length ? `

De här minnesmapparna ligger någon annanstans och kopierades inte:

${elsewhere.join("\n")}` : ""}
`,
  },
};
