// Exact existing term exceptions: remove entries when translations are corrected.
// Context exceptions are not translation debt (messenger chats, record as a verb, Forest daily record).
// Do not add baseline exceptions for new strings. See docs/i18n.md.
import type { MessageKey } from "./locales/en"

export const termDebt: Record<string, ReadonlyArray<readonly [MessageKey, string]>> = {
  "ko:note": [
    [
      "Compact daily notes for owner review.",
      "일일 노트를 정리해 소유자가 검토할 수 있게 합니다."
    ],
    [
      "I couldn’t find supporting notes for that question. One DB has {total} records, including {tasks} tasks, {projects} projects and {events} events. Try a project name or a tag.",
      "이 질문에 맞는 노트를 찾지 못했습니다. One DB에는 기록이 {total}개 있고, 그중 작업은 {tasks}개, 프로젝트는 {projects}개, 일정은 {events}개입니다. 프로젝트 이름이나 태그로 물어보세요."
    ],
    [
      "No daily notes to compact.",
      "정리할 일일 노트가 없습니다."
    ],
    [
      "Compacted {notes} daily notes into {facts} highlights for owner review.",
      "일일 노트 {notes}개를 하이라이트 {facts}개로 정리했고, 확인을 기다립니다."
    ],
    [
      "Local models, memory, records and notes keep working; network models and web search need a connection.",
      "로컬 모델, 메모리, 기록과 노트는 계속 작동합니다. 네트워크 모델과 웹 검색은 연결이 필요합니다."
    ],
    [
      "Runs through the {command} command, with the account signed in there. It receives your message and matching notes.",
      "{command} 명령과 그 명령에 로그인된 계정으로 실행됩니다. 메시지와 관련 노트가 전달됩니다."
    ],
    [
      "Recent daily notes",
      "최근 데일리 노트"
    ],
    [
      "Import and export notes",
      "노트 가져오기와 내보내기"
    ],
    [
      "Bring in an Obsidian vault, a Markdown export of Notion or a folder with Markdown notes. You see first what would happen. Nothing that is here already is overwritten.",
      "Obsidian 보관함, Notion의 Markdown 내보내기, Markdown 노트가 든 폴더를 가져옵니다. 어떻게 되는지 먼저 보여 주며, 이미 있는 것은 덮어쓰지 않습니다."
    ],
    [
      "Choose a zip or notes…",
      "zip 또는 노트 선택…"
    ],
    [
      "Skip the note",
      "그 노트는 건너뛰기"
    ],
    [
      "Reading the notes…",
      "노트를 읽는 중…"
    ],
    [
      "A folder with Markdown notes",
      "Markdown 노트 폴더"
    ],
    [
      "Links to other notes: {count}",
      "다른 노트로 가는 링크: {count}"
    ],
    [
      "No notes were found.",
      "노트를 찾지 못했습니다."
    ],
    [
      "Records become Markdown notes with their fields at the top and their files beside them. Solum can import them again as they were.",
      "기록은 맨 위에 항목이 적힌 Markdown 노트가 되고, 파일은 옆에 함께 저장됩니다. Solum에서 다시 그대로 가져올 수 있습니다."
    ],
    [
      "These notes, or what is here already, have changed since the preview. Nothing was imported. Look at the new preview first.",
      "미리 본 뒤에 노트나 여기 있는 것이 바뀌었습니다. 아무것도 가져오지 않았습니다. 새 미리보기를 먼저 확인하세요."
    ],
    [
      "{model} searches the web with what you write in this chat. Your notes, files and earlier answers are not part of the search.",
      "{model}이(가) 이 채팅에 쓴 내용으로 웹을 검색합니다. 노트, 파일, 이전 답변은 검색에 쓰이지 않습니다."
    ],
    [
      "{model} chooses tools from what you write in this chat. Your notes, files and earlier answers are not part of it, but what a tool answers is.",
      "{model}이(가) 이 채팅에 쓴 내용을 보고 도구를 고릅니다. 노트, 파일, 이전 답변은 쓰지 않지만 도구가 답한 내용은 씁니다."
    ],
    [
      "From now on. It is a second copy of your messages, notes and files in this workspace and its backups, and it stays when you delete the original. Switching it off deletes the words that were kept here, not those in backups.",
      "지금부터 적용됩니다. 메시지, 노트, 파일의 내용이 이 작업 공간과 백업에 한 번 더 저장되고, 원본을 지워도 남습니다. 끄면 여기에 보관한 내용은 삭제되지만 백업에 든 것은 남습니다."
    ]
  ],
  "ko:record": [
    [
      "Records",
      "레코드"
    ],
    [
      "Off keeps imported captures as records only.",
      "끄면 가져온 캡처를 레코드로만 보관합니다."
    ]
  ],
  "ko:chat": [
    [
      "Chat",
      "대화"
    ],
    [
      "Auto asks the models in your list and says why. Manual always asks the default model. You can still pick another in the chat.",
      "자동은 목록에 있는 모델 중에서 골라 요청하고 그 이유를 알려 줍니다. 수동은 항상 기본 모델에 요청합니다. 대화에서 다른 모델을 고를 수도 있습니다."
    ],
    [
      "Solum Local looks only at your message, not at the chat before it.",
      "Solum Local은 이전 대화를 보지 않고 이번 메시지만 봅니다."
    ]
  ],
  "ja:record": [
    [
      "Local models, memory, records and notes keep working; network models and web search need a connection.",
      "ローカルモデル、メモリ、記録、ノートは引き続き使えます。ネットワークモデルとウェブ検索には接続が必要です。"
    ],
    [
      "Use my records and memory",
      "自分の記録とメモリも使う"
    ],
    [
      "{model} searches the web for what was said. The words of the search leave this computer. Your records and memory are never in that request.",
      "{model} が話された内容をウェブで調べます。検索の言葉はこのコンピューターの外に出ます。記録とメモリがその依頼に含まれることはありません。"
    ]
  ]
}

export const termContext: Record<string, readonly MessageKey[]> = {
  "ko:chat": [
    "Looking for chats…",
    "Show chats",
    "No iMessage chats found. Send a message to that account first.",
    "Chat that Solum answers",
    "Connect this chat?",
    "Does another assistant answer in this chat? Then give Solum a name here, and set the other one to leave such messages alone. Otherwise both of them answer.",
    "Solum answers in the chat {name}.",
    "Solum forgets this chat and the password. Messages that were sent stay where they are."
  ],
  "ja:record": [
    "Test a request without executing it. The audit log records each test.",
    "The keeper writes the daily record and files it, every day and with your model budget. Solum cannot do that yet.",
    "The keeper writes the daily record and files it, every day and with your model budget. You can let Solum do that once it is set up there.",
    "The daily record keeps up",
    "Write the daily record of the forest",
    "File the daily record of the forest",
    "{name} keeps this forest: it writes the daily record and files it.",
    "Nobody keeps this forest: no daily record is written, and nothing is filed.",
    "When the MCP server is off, no agent gets anything from Solum from its next request on. When only HTTP is off, agents that start the MCP program of Solum themselves still can. The capture switches record nothing in this version."
  ]
}
