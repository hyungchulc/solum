type DocsSection = {
  id: string;
  h: string;
  p: string[];
  list?: string[];
  code?: { label: string; text: string };
  links?: [string, string][];
};

export type DocsGuide = {
  nav: string;
  title: string;
  description: string;
  lead: string;
  sections: DocsSection[];
};

type DocsPageKey = "install" | "connect-cli" | "memory" | "backups" | "updates" | "privacy" | "collect";

export type DocsText = {
  kicker: string;
  indexTitle: string;
  indexDescription: string;
  indexLead: string;
  indexNote: string;
  updated: string;
  navTitle: string;
  navLabel: string;
  readMore: string;
  cards: { href: string; title: string; body: string }[];
  moreTitle: string;
  moreLinks: [string, string][];
  pages: Record<DocsPageKey, DocsGuide>;
  back: string;
  prev: string;
  next: string;
};

export type ChangelogText = {
  kicker: string;
  title: string;
  description: string;
  lead: string;
  updated: string;
  stageTitle: string;
  stage: [string, string][];
  entriesTitle: string;
  entries: { date: string; label: string; items: string[] }[];
  note: string;
};

// Docs: only what the repository on main does now. Every fact comes from README.md, docs/ or the code.
const docs: DocsText = {
  kicker: "Documentation",
  indexTitle: "Solum docs",
  indexDescription: "How to build and run Solum today, connect the AI command-line tools you already use, work with Memory Forest, back up and restore, update, and keep your data private.",
  indexLead: "How to build and run Solum today, connect the AI tools you already use, work with its memory, back it up, and keep what is yours on your computer.",
  indexNote: "Solum is in development. There is no public download, released version, or release date yet. These pages describe what the source on main does now, and say when something is not built yet.",
  updated: "Written from the repository on January 1, 2027 (main at b3d7d91ed)",
  navTitle: "Docs",
  navLabel: "Documentation pages",
  readMore: "Read",
  cards: [
    {
      href: "/docs/install/",
      title: "Install and run",
      body: "Requirements, running in a browser, building the macOS desktop app, and where your workspace lives.",
    },
    {
      href: "/docs/connect-cli/",
      title: "Connect AI tools",
      body: "Claude Code, Codex, Gemini, OpenCode, Ollama, your own API keys, and other agents over MCP.",
    },
    {
      href: "/docs/memory/",
      title: "Memory Forest",
      body: "How the default memory is laid out, who may change it, and how to review, restore, or remove changes.",
    },
    {
      href: "/docs/backups/",
      title: "Backup and restore",
      body: "What a backup holds, how to schedule it, encrypt it with a passphrase, and restore safely.",
    },
    {
      href: "/docs/updates/",
      title: "Updates",
      body: "What is in place for updates today, and how to move a self-build to newer code.",
    },
    {
      href: "/docs/privacy/",
      title: "Privacy and your data",
      body: "What stays on your computer, what leaves it, and the switches in Privacy & Security that control it.",
    },
    {
      href: "/docs/collect/",
      title: "What Solum collects",
      body: "Every field an opt-in telemetry payload may carry, what is never sent, and how to turn it off, reset, or delete it.",
    },
  ],
  moreTitle: "More about Solum",
  moreLinks: [
    ["Privacy and data", "/privacy/"],
    ["License", "/license/"],
    ["Questions and answers", "/faq/"],
  ],
  pages: {
    "install": {
      nav: "Install and run",
      title: "Install and run",
      description: "Requirements, running Solum from source in a browser, building the macOS desktop app, and where the workspace is stored.",
      lead: "Solum is built from its source today. There is no installer or public download yet. These are the steps the repository gives for the current main.",
      sections: [
        {
          id: "before",
          h: "Before you start",
          p: [
            "Solum is not released yet: there is no public download, installer, or release date. The first beta is planned for macOS. Today it is developed and run on macOS; Windows and Linux can run it from source, and a Linux package build has not been tried on a real computer yet.",
          ],
          list: [
            "Node.js 22.13 or newer (tested on Node 24) and pnpm 10 or newer.",
            "For the chat: a signed-in Claude Code, Codex, or Gemini CLI, OpenCode, a local Ollama model, or your own API key. Without one, notes, search, memory, and live dashboards still work, and the app says that the chat cannot answer.",
            "For the native desktop app: Rust and the Tauri v2 system prerequisites.",
          ],
          links: [
            ["License", "/license/"],
            ["Questions and answers", "/faq/"],
          ],
        },
        {
          id: "browser",
          h: "Run in a browser",
          p: [
            "Clone the public repository and start the development build. Then open http://127.0.0.1:1420 in your browser.",
            "pnpm dev starts the local daemon solumd on http://127.0.0.1:47821 and the app UI. Workspace data is stored in ~/.solum; set SOLUM_WORKSPACE_DIR to choose another folder and SOLUM_PORT to change the daemon port.",
          ],
          code: {
            label: "Terminal",
            text: "git clone https://github.com/hyungchulc/solum.git\ncd solum\npnpm install --frozen-lockfile\npnpm build\npnpm dev",
          },
        },
        {
          id: "desktop",
          h: "Build the macOS desktop app",
          p: [
            "The packaged desktop app starts its own background service and requires an authenticated connection before it opens a workspace. On a Mac, pnpm release:mac:local builds it. The Tauri CLI is not installed by pnpm install, so a debug app is built from apps/desktop with a pinned CLI version:",
            "On Linux on x64, pnpm build:linux:local makes a folder with the app, its Node, and its solumd, and pnpm build:linux:package makes an unsigned .deb, AppImage, and .rpm. Nobody has installed one on a real computer yet. On Windows there is no installer; Solum runs from source and its package is not built yet.",
          ],
          code: {
            label: "macOS debug app",
            text: "cd apps/desktop\npnpm dlx @tauri-apps/cli@2.13.1 build --debug --bundles app",
          },
        },
        {
          id: "workspace",
          h: "Where your data lives",
          p: [
            "A workspace is one local folder, by default ~/.solum. It holds the One DB database (solum.db), uploads, memory folders, and settings. The database itself is not encrypted; backups can be encrypted with a passphrase.",
            "Keep the workspace on a local disk. Sync folders such as iCloud Drive, Dropbox, OneDrive, and Google Drive, and network filesystems, can copy or lock the database and its sidecar files out of step and corrupt SQLite. Solum warns about sync folders and refuses a network filesystem unless SOLUM_ALLOW_NETWORK_WORKSPACE=1 is set. Use backups to keep a copy somewhere else.",
          ],
          links: [
            ["Backup and restore", "/docs/backups/"],
            ["Privacy and your data", "/docs/privacy/"],
          ],
        },
        {
          id: "doctor",
          h: "Check the setup",
          p: [
            "solum doctor checks Node, workspace access and database file modes, loopback port availability, where each AI program is and its sign-in status, memory folder reachability, scheduler settings, and local Ollama inventory without changing anything. Warnings exit 0 and failures exit 1; add --json for a machine-readable report.",
            "When the daemon is running, Settings → Advanced → Setup health → Check setup runs the same redacted diagnostics. The report omits user and provider output and whole paths unless --full is given.",
          ],
          code: {
            label: "Terminal",
            text: "node packages/daemon/dist/solum.js doctor",
          },
        },
      ],
    },
    "connect-cli": {
      nav: "Connect AI tools",
      title: "Connect AI tools",
      description: "How Solum finds and runs Claude Code, Codex, Gemini (Antigravity), OpenCode, Ollama and your own API keys, and how other agents reach Solum over MCP.",
      lead: "Solum starts the official command-line tools already on your computer and uses their own logins. It never reads a CLI's token.",
      sections: [
        {
          id: "setup",
          h: "What Setup looks for",
          p: [
            "At first launch, Setup looks for Claude Code (claude), Codex (codex), Gemini (agy), Grok (grok), the Cursor CLI, OpenCode (opencode), and Ollama. It asks each installed Claude, Codex, Gemini, supported Grok CLI or Grok Build whether it is signed in and preselects one of those, or Auto when there are more. You can change it before you finish.",
            "Each CLI keeps its own login, and Solum never reads a CLI token. Grok CLI (grok 1.x) and Grok Build (cursor-agent or grok 2.x) can answer when their installed versions support all the required safety controls, and the older Cursor CLI gets nothing from Solum yet. On a Mac, Setup can also start a Grok sign-in after the xAI signature check. OpenCode 2 needs no account; Solum asks before using a free model whose terms may let your data improve it.",
          ],
          list: [
            "Claude Code (claude): models through your Claude subscription or Anthropic account.",
            "Codex (codex): models through your OpenAI account.",
            "Antigravity CLI (agy, Gemini): models through your Google account.",
            "OpenCode 2 (opencode): free models with no account required.",
            "Ollama: models downloaded on this computer. Solum uses an Ollama that is already running and does not install or start one.",
          ],
        },
        {
          id: "fetch",
          h: "When a CLI is missing",
          p: [
            "Setup can fetch Claude Code, Codex, the Antigravity CLI, or OpenCode from its maker, compare it with the maker's checksum, check the maker's signature, and then go on to sign-in in your browser. OpenCode needs no sign-in. Nothing is fetched before you press the button that names the program.",
            "On macOS the programs go to the user's own folders (~/.local/bin, or the location Claude's installer uses). On Windows Solum fetches Claude Code, Codex, Antigravity, and OpenCode into %USERPROFILE%\\.local\\bin. Linux keeps the maker's page. A program installed another way, such as from Homebrew or npm, is never replaced.",
          ],
        },
        {
          id: "models",
          h: "Choose models and add a key",
          p: [
            "In the chat you choose who answers in three menus of the message field: the provider, its model, and how long that model thinks. With Quota, Solum takes the connected program with the most left of its plan until the reset. Workers and jobs choose for themselves, by the work and by what is left. Each answer says which model answered and who chose it.",
            "You can add your own API key for OpenAI, Anthropic, xAI, or Google (Gemini) as a second way beside the CLIs. The company bills you for each use, and Solum asks for your yes to that first. Keys stay in the secure storage of this computer (macOS keychain, Linux Secret Service keyring, or Windows Credential Manager). These models get no tools and no web search.",
          ],
        },
        {
          id: "permissions",
          h: "What a CLI may do when it answers",
          p: [
            "For each installed program you choose how Solum starts it: Manual (the default: no tools, the program only writes an answer), Auto (its own tools, and it checks itself what is safe), or Bypass permissions (its own tools without questions, after a warning that names the version). Only the levels your installed version's help lists can be chosen, and an update of the program puts it back to Manual.",
            "Jobs, messengers, meetings, incognito, private mode, and answers that use the web or your tools always stay in Manual.",
          ],
        },
        {
          id: "agents",
          h: "Other agents on this computer (MCP)",
          p: [
            "Solum runs a local MCP server. Under Connections → Agents on this computer, one press adds Solum to Claude Code or Codex after showing the exact command, and takes it out again. Any other MCP agent gets a command or JSON lines to copy. Each agent has a key of its own that you can take back alone, and this works with the packaged app; it is not on Windows yet.",
            "An agent can search and read records, the timeline, meetings, and usage. Memory pages need your permission for each agent: the first time one asks, a notice leads to Memory Forest access in Security, where you choose all pages, some layers, folders, or tags, and whether the agent may also propose changes. Until then it reads no page. Proposals wait for your approval.",
            "When you run Solum from the sources, an MCP client can also point at http://127.0.0.1:47821/mcp, or start node packages/daemon/dist/mcpStdio.js over stdio.",
          ],
          code: {
            label: "MCP over HTTP, from the sources",
            text: '{\n  "mcpServers": {\n    "solum": {\n      "url": "http://127.0.0.1:47821/mcp"\n    }\n  }\n}',
          },
          links: [
            ["Memory Forest", "/docs/memory/"],
            ["Privacy and your data", "/docs/privacy/"],
          ],
        },
      ],
    },
    "memory": {
      nav: "Memory Forest",
      title: "Memory Forest",
      description: "How Solum's default memory works: Markdown layers, proposals you approve, author tags, earlier versions, and other memory options.",
      lead: "Memory Forest is Solum's default memory. It is a set of Markdown pages kept in your workspace, so every AI you connect reads and writes the same memory of you.",
      sections: [
        {
          id: "what",
          h: "What the Memory Forest is",
          p: [
            "Memory Forest is a hierarchical set of Markdown pages. Pages under 01-xltm, 02-ltm, 03-mtm, 04-stm, and 05-daily belong to those layers; all other pages count as wiki pages. The files sit in the memory-forest folder of your workspace and can be opened, edited, or backed up with any editor.",
            "Other memory options exist behind the same interface: LLM Wiki (an interlinked Markdown wiki with index.md, entities/, topics/, and log.md), a folder of Markdown notes you already have, or your own memory as a plugin, such as Mem0 on a server you run yourself. One memory is in use at a time. You can connect an existing folder, start fresh, or copy between memories after seeing what would change.",
          ],
        },
        {
          id: "proposals",
          h: "Writes wait for your approval",
          p: [
            "Every agent writes into the same pages, and each entry shows who wrote it. When an agent proposes a memory, the proposal waits until you approve it; once approved, the entry is tagged with the agent, its model, and its session, and By date in Memory can show one author alone. What an agent or the nightly summary wants to write into the upper layers of the forest always waits for you. What you write yourself is saved at once.",
            "Nothing of a proposal reaches a page before you approve it. When a page has changed since an earlier version was taken, both texts are shown before one is put back.",
          ],
        },
        {
          id: "versions",
          h: "Earlier versions, delete, and removal",
          p: [
            "A page shows its earlier versions, who made each change and what was different, and can put a version back. You can delete a page and bring it back from the trash. For the memories Solum keeps itself, you can remove old texts for good, for one page or all, with a list of what goes and what Solum cannot reach.",
            "Settings → Advanced sets how many days earlier versions of memory pages and the trash are kept. At first they stay without an end. Removing them sooner does not touch backups that already exist.",
          ],
        },
        {
          id: "access",
          h: "What an agent may read",
          p: [
            "Memory pages are not open to every agent by default. The first time an agent asks, a notice leads to Memory Forest access in Security, where you choose all pages, some layers, folders, or tags, and whether it may also propose changes. You can take the answer back at any time, and the next read is refused.",
            "In Memory, search runs on this computer by words, meaning, structure, or a hybrid of them. Private mode and exclusion rules hold for memory text that goes to a model elsewhere, and words you exclude are kept back from what agents read.",
          ],
          links: [["Privacy and your data", "/docs/privacy/"]],
        },
        {
          id: "agent-forest",
          h: "An Agent Memory Forest of your own",
          p: [
            "If you use the separate Agent Memory Forest program (github.com/hyungchulc/agent-memory-forest) on this computer, Solum can set itself up as one of its agents. It asks the questions of forest setup in the app and shows what would be written before writing anything, then brings your chats there as you answered them and shows what forest doctor finds.",
            "After a yes of its own, you can add three nightly passes that keep that forest: the daily record, filing, and upkeep. Each has a model that you pick and is off until you say yes to exactly this forest, agent, model, and pass. A pass works on a copy with a few tools and only writes what forest check and forest lint show is no worse than before.",
          ],
          links: [["Backup and restore", "/docs/backups/"]],
        },
      ],
    },
    "backups": {
      nav: "Backup and restore",
      title: "Backup and restore",
      description: "What a Solum backup contains, how to schedule and encrypt it, and what happens when you restore.",
      lead: "Settings → Advanced → Backups makes, checks, schedules, and restores backups of a workspace. Solum never sends a backup anywhere.",
      sections: [
        {
          id: "what",
          h: "What a backup contains",
          p: [
            "A backup is a folder named solum-backup- followed by its date, in the folder you chose. It holds solum.db (records, trash, history, chats, rules, settings, job runs, usage, audit log), the uploads the database lists, the memory folders in the workspace, and a manifest.json with the size and SHA-256 of every file. The database is copied with VACUUM INTO, so it is consistent even while Solum writes.",
            "Not in a backup: passwords of connected messengers, MCP server sign-ins, calendar passwords, your own API keys, the key of a sync folder, copies of CLI settings, and anything Claude, Codex, or Ollama keep. Connect those again on another computer.",
          ],
        },
        {
          id: "where",
          h: "Where to keep backups",
          p: [
            "Keep the workspace on a local disk, and choose a backup folder outside it. Another disk or a cloud backup service is fine. Do not keep the workspace itself in a sync folder or a network filesystem; use backups for that instead.",
            "A backup is marked Not complete when a file the database lists is missing from disk or a link inside a folder cannot be copied. Solum still makes it, names each path, and tells you before a restore.",
          ],
        },
        {
          id: "schedule",
          h: "Schedule and encrypt backups",
          p: [
            "Back up on a schedule turns on the job Workspace Backup; its time can be changed in the Scheduler. It keeps the number of backups you set and checks the newest before removing older ones. A backup can also be a step of the nightly run. When the backup folder is not there, such as on a disk that is not connected, the job fails and Solum tells you.",
            "Encrypt new backups asks for a passphrase of at least 12 characters, twice. Nobody can recover it and Solum does not keep it. Encrypted backups use the age format, so they also open without Solum. Encryption applies to new backups only; older plain backups stay readable, and you can delete them yourself. Restoring an encrypted backup asks for the passphrase before anything changes.",
          ],
        },
        {
          id: "restore",
          h: "Restore a backup",
          p: [
            "Choose a backup in the Backups panel and confirm, with its passphrase if it is encrypted. Solum checks every file and puts a copy into the workspace, which needs as much room as the backup and 300 MB more. A damaged backup, one changed since it was made, or one from a newer version is refused.",
            "Close agents that use solum-mcp and restart Solum. The workspace from before is moved into before-restore-… and Solum never deletes it; to go back, stop Solum and move its content back. Cancel the restore in the Backups panel while it is being prepared.",
          ],
        },
        {
          id: "after",
          h: "After a restore, some things stay off",
          p: [
            "A restore is not a new yes. What you switched off or narrowed here stays off, and access for agents, capture, scheduled jobs, messengers, connected MCP servers, paired devices, and app plugins wait until you turn them on again. The Backups panel names each one. Settings never allow more than the workspace did before the restore.",
            "If the earlier database is missing or too damaged to read, records and history come back but agent access, capture, scheduled work, external model routing, and telemetry stay off until you choose again.",
          ],
          links: [
            ["Updates", "/docs/updates/"],
            ["Privacy and your data", "/docs/privacy/"],
          ],
        },
      ],
    },
    "updates": {
      nav: "Updates",
      title: "Updates",
      description: "What Solum does about updates today: there is no released version and no update check in the app yet, and how to update a self-build.",
      lead: "There is no released version of Solum yet, so nothing updates itself today. This page says what is in the code for updates and what to do with a self-build meanwhile.",
      sections: [
        {
          id: "today",
          h: "What works today",
          p: [
            "No Solum version has been released, and the app has no update check, download, or automatic install yet. The update code in packages/core/src/updates/updateCheck.ts is not called by the app. Update checks and automatic updates are tracked as #134 in the public repository.",
            "Public GitHub Releases carry no binaries. The only way to get Solum today is to build it from source. To move a self-build to the newest code:",
          ],
          code: {
            label: "Update a self-build",
            text: "git pull\npnpm install --frozen-lockfile\npnpm build",
          },
        },
        {
          id: "check",
          h: "What the update code will require",
          p: [
            "The planned update feed is a small signed JSON document. Its signature is an Ed25519 signature checked against the owner's public key that the app holds; anything that key did not sign is refused. A release lists a version, notes, a publication date, and one file per platform with its size and SHA-256.",
            "Solum will tell you about a new version and install it only after you press. On Linux, an installed .deb or .rpm package is never replaced by Solum: it says that a version exists and opens its page.",
          ],
        },
        {
          id: "linux",
          h: "Linux packages",
          p: [
            "An unsigned .deb, AppImage, and .rpm can be built with pnpm build:linux:package. Nobody has installed one on a real computer yet. A computer with a .deb hears only of a version that has a .deb, and one with an AppImage only of a version for it.",
          ],
        },
        {
          id: "verify",
          h: "Check a build before you rely on it",
          p: [
            "A start after a crash or a force quit names what was cut off, and two unclean stops within ten minutes ask whether to start in safe mode. Settings → Advanced → Setup health and solum doctor check the setup without changing anything.",
          ],
          links: [
            ["Install and run", "/docs/install/"],
            ["Backup and restore", "/docs/backups/"],
          ],
        },
      ],
    },
    "privacy": {
      nav: "Privacy and your data",
      title: "Privacy and your data",
      description: "What Solum keeps on your computer, what leaves it, and the switches in Privacy & Security that control it.",
      lead: "Solum is local-first: your notes, tasks, chats, and memory live in a folder on your computer, and the background service listens only on loopback. When you ask a model or send something to a tool you connected, it goes to that provider through your own account. An agent connected to Solum can also read records, the timeline, and meetings by itself, and what it reads can go to its provider.",
      sections: [
        {
          id: "local",
          h: "What stays on your computer",
          p: [
            "Notes, tasks, projects, chats, meetings, memory pages, settings, and the audit log live in the workspace folder (by default ~/.solum). The local database is not encrypted, so anyone who can read your files or an unencrypted backup can read it; backups can be encrypted with a passphrase.",
            "solumd listens only on 127.0.0.1 and refuses requests from other websites. Search runs on this computer. The current build sends no usage data and no crash reports. The Share anonymous usage data switch in Settings → Privacy & Security is off, and turning it on is never a yes by itself: this workspace also needs an explicit consent to field list version 1, and the place in the app to give it is still to come. The exact field list, what is never sent, and how to reset or turn it off are on What Solum collects.",
          ],
          links: [
            ["What Solum collects", "/docs/collect/"],
            ["Full privacy and data page", "/privacy/"],
          ],
        },
        {
          id: "leaves",
          h: "What leaves, and the list of what was sent",
          p: [
            "A model that runs on this computer receives nothing over the network. When you ask a cloud model, your message and whatever context was added go to that provider through your own account.",
            "Every request to a model, every call of a tool, every answer sent through a messenger, and every task an agent takes gets an entry under Usage → What leaves your computer: when, to whom, what kinds of content by name, how much, and which yes of yours allowed it. The exact words are kept only if you switch that on. Solum sends the list nowhere, and agents over MCP cannot read it. What a connected agent reads from Solum by itself is not in that list, and what it reads can go to its provider.",
          ],
        },
        {
          id: "private",
          h: "Private mode and incognito",
          p: [
            "Private mode takes out what it recognizes before a request goes to a model that does not run on this computer: email addresses, phone and card numbers, Korean resident numbers, keys and passwords it recognizes, and names on your list, and puts them back into the answer here. Other names, street addresses, and dates of birth go only where the words around them make it sure. It misses some, and it does not recognize health or money matters. You can turn it on for one message, the Home conversation, or a project, and what a private message had stays out of later requests.",
            "Incognito discards chats and their files when you leave. In an incognito session, capture and recordings are refused, and jobs, messengers, imports, changes by agents, and plugins wait. What you save yourself is kept.",
          ],
        },
        {
          id: "controls",
          h: "Exclusions, captures, and problem reports",
          p: [
            "Exclude App and Exclude Notifications rules filter sensitive content before it is stored and keep it back from agents in everything they read. Captured text has what looks like a key or a password taken out before it is stored (on by default), though it does not look at pictures.",
            "Help → Report a problem builds a text with versions, the doctor report, counts, and switches, but no names, titles, paths, addresses, model output, or error messages. Solum shows the exact text first and cannot send it; you save or copy it yourself. Settings → Privacy & Security → Privacy at a glance summarizes what is on this computer and what can leave.",
          ],
          links: [
            ["Memory Forest", "/docs/memory/"],
            ["Privacy and data", "/privacy/"],
          ],
        },
      ],
    },
    "collect": {
      nav: "What Solum collects",
      title: "What Solum collects",
      description: "Every field Solum's opt-in telemetry can carry, what is never sent, and why this build sends no usage data or crash reports over the network.",
      lead: "Solum's telemetry is off by default and opt-in only. This build sends no usage data and no crash reports over the network: no sender exists. This page lists every field a payload may carry, taken from the app's own telemetry schema, and everything that is never sent.",
      sections: [
        {
          id: "today",
          h: "This build sends no telemetry",
          p: [
            "The telemetry schema declares transport: \"none\" and sendsNothing: true. There is no sender in this build: the telemetry code alone opens no socket, makes no fetch and sends no extra request. After you opt in, a payload is built only as a local preview, and nothing leaves your computer.",
            "Telemetry and crash sharing are off by default, twice. The Share anonymous usage data switch in Settings → Privacy & Security starts off, and turning it on is never a yes by itself: a separate explicit consent to this exact field list (terms version 1) must be given in this workspace. There is no place in the app to give that second yes yet (#170); today only the local daemon's PUT /api/telemetry/consent records it. First-run setup asks no telemetry question. Update checks (#134) and the server (#172) are later work; until they land, no transport exists that could send anything.",
            "The fields exist to count installs and active installs, know which Solum versions, platforms and languages to support, and fix crashes. No server-side retention period is set yet, and none can apply while no telemetry is sent.",
          ],
          list: [
            "Schema version: 1",
            "Terms (field list) version: 1",
            "Transport: none — this build sends no telemetry over the network.",
            "Payload limit: at most 20 crash summaries, each counting 1 to 1000 occurrences.",
            "Local send history: at most 50 payloads; it is empty in this build because no telemetry is sent.",
          ],
        },
        {
          id: "fields",
          h: "Payload fields",
          p: [
            "A payload may carry only these top-level fields, in this shape. The validator refuses a missing or unknown field, a value outside its fixed form, and any forbidden field name at any depth.",
          ],
          list: [
            "schema (integer) — Payload schema version (1).",
            "installId (uuid) — Random install ID (UUID v4), generated only after opt-in. Not derived from hardware, account, name or disk; reset or deleted when telemetry is turned off.",
            "version (string) — Solum version, for example 0.1.0.",
            "channel (enum) — Update channel: stable or beta.",
            "platform (enum) — OS family: macos, windows, linux (or unknown).",
            "osVersion (string) — Coarse OS version as dotted numbers only (for example 26.1), or unknown.",
            "arch (enum) — CPU architecture: arm64 or x64 (or unknown).",
            "language (enum) — App language from the fixed list (en, ko, ja, ...), or unknown.",
            "locale (string) — OS locale tag such as ko-KR, or unknown.",
            "firstSeenDay (date) — UTC day (YYYY-MM-DD) this install was first seen, rounded to the day.",
            "lastSeenDay (date) — UTC day (YYYY-MM-DD) of this check, rounded to the day.",
            "crashes (array) — Up to 20 locally stored crash summaries, only while crash sharing is on; empty otherwise.",
          ],
        },
        {
          id: "crashes",
          h: "Crash summaries",
          p: [
            "Crash summaries are kept locally first, only while crash sharing is on; otherwise crashes is an empty list. At most 20 summaries are kept in telemetry/crashes.jsonl. Each summary has these fields:",
          ],
          list: [
            "day (date) — UTC day (YYYY-MM-DD) of the crash or error, rounded to the day.",
            "errorType (string) — Error class name such as TypeError, or UncleanStop.",
            "code (string) — A fixed system or Node.js error code such as ENOENT, when there is one.",
            "where (string) — Scrubbed place: a path inside Solum's own code (relative, no user folder), or outside, node or unknown.",
            "count (integer) — How many times this error was seen, 1 to 1000.",
            "fatal (boolean) — Whether it ended the daemon or the app.",
            "version (string) — Solum version that reported it.",
          ],
        },
        {
          id: "scrubbed",
          h: "What a crash summary never holds",
          p: [
            "An error message is never included, because a message can hold a file name or a path such as ENOENT: no such file, open '/Users/kim/private.md'. A place is a relative path inside Solum's own code (for example core/... or daemon/...), or one of the fixed words outside, node or unknown. An absolute path, a home folder, a Windows path, a file URL, a .. path, or a path with a user name or an email becomes outside.",
            "Harvesting copies only the kind, code, scrubbed place and version from the local crash and error logs, which never hold an error message. Harvesting again replaces the local summaries with the current logs, so one crash is not counted again for every opt-in.",
          ],
        },
        {
          id: "never",
          h: "What is never sent",
          p: [
            "These never appear in a telemetry payload or a stored telemetry record:",
          ],
          list: [
            "names", "emails", "account names", "file names", "notes", "chats", "memory", "recordings", "transcripts",
            "prompts or answers", "CLI account details", "IP addresses", "home folder paths", "user names in stack traces",
          ],
        },
        {
          id: "forbidden",
          h: "Forbidden field names",
          p: [
            "The validator also refuses any field whose name is on this forbidden key list, at any depth in a payload or a stored record:",
          ],
          code: {
            label: "Forbidden field names (case-insensitive, refused at any depth)",
            text: "name, userName, username, user, email, emailAddress, account, accountName, cliAccount,\nfile, fileName, filename, path, filePath, homeDir, home, host, hostname, ip, address,\nprompt, answer, message, text, content, title, note, notes, chat, memory, recording,\ntranscript, record, token, key, secret, password, hardware, serial, mac, stack",
          },
        },
        {
          id: "off",
          h: "Turn it off, reset, or delete",
          p: [
            "Turn telemetry off with the Share anonymous usage data switch in Settings → Privacy & Security; it is off by default. Turning the switch off ends the consent record in the same step and deletes the whole telemetry folder in the workspace (telemetry/): the random install ID (install.json), the local crash summaries (crashes.jsonl) and the send history (history.jsonl). Resetting settings deletes the same folder.",
            "To reset the install ID, the local daemon offers POST /api/telemetry/install-id/reset while consent is on; it needs the header X-Solum-Request: 1. The old ID is replaced with a new random UUID v4, and the send history already recorded stays. Opting in fresh again after turning it off also starts clean: an earlier install ID, crash summaries and history are removed before a new ID is made.",
            "A backup does not carry the telemetry folder. A restore deletes the consent record and the telemetry folder, so a yes kept in a backup never comes back as a yes. Exporting everything leaves the consent record behind.",
            "The place in the app to give the second yes, and a Settings → Privacy & data panel that shows the exact last and next payload, the send history and a reset button, are still to come (#170). Today the read-only preview is available from the local daemon at GET /api/telemetry, and the explicit consent is recorded only by PUT /api/telemetry/consent.",
          ],
        },
        {
          id: "more",
          h: "More about privacy",
          p: [
            "How Solum handles your data in the rest of the app:",
          ],
          links: [
            ["Privacy and your data", "/docs/privacy/"],
            ["Privacy and data", "/privacy/"],
          ],
        },
      ],
    },
  },
  back: "All docs",
  prev: "Previous",
  next: "Next",
};

// Changelog: dates and changes taken from the first-parent history of main (git log, December 28-31, 2026).
const changelog: ChangelogText = {
  kicker: "Changelog",
  title: "What has changed in Solum",
  description: "Dated notes from Solum's development history, taken from the repository's git history. No version has been released yet.",
  lead: "Solum has no released version yet. This page records what changed on main, day by day, taken from the repository's git history. Each entry lists work merged to main, not features available in an installer.",
  updated: "Through December 31, 2026 (main at 6a22f8794)",
  stageTitle: "Where the project is",
  stage: [
    ["Version", "0.1.0 in development. No version has been released, and there is no public download, installer, or release date yet."],
    ["First release planned", "macOS first. Windows and Linux can run Solum from source today."],
    ["Source", "The repository is public on GitHub. Personal, non-commercial self-builds are free; companies and organizations need a license."],
  ],
  entriesTitle: "Development history",
  entries: [
    {
      date: "2026-12-31",
      label: "Connections, the first screen, and platform groundwork",
      items: [
        "Home can look in connected Google Workspace, Apple Mail, Apple Notes, and Apple Contacts, and read Google Drive files you pick (#521, #629, #849).",
        "Google Calendar and task lists sync both ways, and repeating events can be changed at Google (#143, #144, #851, #871).",
        "Arrange the parts of the first screen by hand (#519), and ask in chat for a widget of your own (#770, #847).",
        "Use more than one account of Claude Code or Codex (#629, #709), and send the next message on Home while an answer is still being written (#717, #718, #777).",
        "Bring earlier Claude Code and Codex conversations into a connected Memory Forest (#622, #842); undo and delete memory pages and remove earlier versions for good (#744, #835).",
        "Private mode for one message, a conversation, or a project (#292, #840), and jobs that run when an event or a meeting ends (#638, #843).",
        "Windows Setup can fetch four AI programs from their makers and check their signatures (#760, #859); Linux packages now include the app, Node, and solumd (#762, #866); Swedish joins as the tenth language (#477, #865).",
      ],
    },
    {
      date: "2026-12-30",
      label: "The macOS milestone: private mode, permissions, and the website forms",
      items: [
        "The macOS milestone branch merged: continuous assistant, Task receipts, and native foundations (#385).",
        "Private mode takes personal data out of requests to models that do not run on this computer (#292, #396).",
        "Per-agent Memory Forest read permissions: choose all pages, some layers, folders, or tags, and whether an agent may propose changes (#524, #626).",
        "CLI permission presets — Manual, Auto, and Bypass permissions — with a check of what the installed program supports (#525, #538).",
        "Setup can install Claude Code or Codex from its maker and go on to sign-in (#421, #632), and OpenCode's free models need no account (#132, #302).",
        "New-model suggestions with a card to review them (#527, #614); Google Drive files can be read with drive.file (#521, #560).",
        "Take everything Solum added to other programs out in one step (#193, #507); connector secrets move to Windows Credential Manager (#168, #658); restore backups whose memory pages have a colon or backslash in the name (#508, #509).",
      ],
    },
    {
      date: "2026-12-29",
      label: "First full day: setup, the website, memory, and connections",
      items: [
        "First-run Setup opens on launch: it detects AI CLIs, checks sign-in, and keeps anonymous usage sharing off unless you switch it on (#322, #341).",
        "The website with the waitlist and company contact form is deployed on Cloudflare Pages (#174, #224).",
        "Privacy at a glance shows what is on this computer, what can leave, and how long it is kept (#384).",
        "Export everything in open formats and prepare to remove Solum (#193, #222); app plugins run from a folder, each in its own process (#194, #383); a skill installs once for every CLI (#183, #290).",
        "Import a whole Notion workspace export and only what changed next time (#277, #380); memory plugins include a Mem0 example (#52, #391); concurrent memory proposals are kept consistent (#413).",
        "Slack direct messages join messaging through an app of your own, and iMessage answers on a new Mac (#17, #434); a phone pairs with a QR code and a yes on the computer (#158, #400).",
        "Meetings get a native on-device speech bridge and recording pipeline (#13, #301, #376); encrypted sync between your own devices is built and switched off (#189, #389); the license terms are rewritten for source and personal builds (#460).",
      ],
    },
    {
      date: "2026-12-28",
      label: "The first day",
      items: [
        "The repository starts with the design, engineering blueprint, and decisions, the core engine — One DB, the security gate, pluggable memory, scheduler, and adapters — and the Tauri v2 shell.",
        "The daemon (REST and MCP) and the React desktop UI arrive with tests and screenshots.",
        "The first pull requests merge: approval for every memory proposal (#1), connecting an existing Agent Memory Forest read-only (#3), importing Reprise moments without duplicates (#2), scheduled jobs at their time (#24), one typed settings store (#26), and chat with Claude, Codex, or Ollama (#27).",
      ],
    },
  ],
  note: "This is a development log, not a release announcement. Entries list work merged to main, not features available in an installer.",
};

export const en = {
  "lang": "en",
  "htmlLang": "en",
  "otherLang": "ko",
  "otherLangLabel": "한국어",
  "otherLangName": "Switch to Korean",
  "meta": {
    "title": "Solum | Save Your Breath. It Read the Screen.",
    "description": "Solum sees what is on your screen and knows you through one local memory shared across Claude Code, Codex, Antigravity, and other AI agents, so your AI gets the work done without the explanation. Personal non-commercial self-builds from authorized source are free; official installers may be offered separately. Join the waitlist for macOS, Windows, Linux, iOS, or Android.",
    "privacyTitle": "Your memories stay yours",
    "privacyDescription": "See what Solum keeps on your device, what it shares with AI services, and what this site stores when you join the waitlist.",
    "licenseTitle": "License",
    "licenseDescription": "Personal, non-commercial self-builds from authorized source are free. Official installers may be offered separately, and companies and organizations need a separate prior written license.",
    "notFoundTitle": "No memory of this page",
    "ogAlt": "Solum. Save your breath. It read the screen.",
    "ogTitle": "Save your breath. It read the screen.",
    "ogDescription": "Sees your screen, knows you across every AI, and gets the work done without the explanation.",
    "faqTitle": "Questions and answers",
    "faqDescription": "Direct answers about Solum: what works today, what is planned, what it costs, where your data lives, and which AI models and agents it works with.",
    "compareTitle": "Solum, Notion, and Obsidian compared",
    "compareDescription": "What Solum, Notion, and Obsidian do differently: where notes live, price, AI, sync, and working together. Facts from each product’s own pages, with the date they were checked."
  },
  "nav": {
    "day": "How it works",
    "forest": "Memory",
    "main": "Main",
    "privacy": "Privacy",
    "docs": "Docs",
    "companies": "Teams",
    "waitlist": "Join waitlist",
    "skip": "Skip to content",
    "theme": "Switch appearance",
    "menu": "Open menu",
    "home": "Solum home"
  },
  "hero": {
    "kicker": "Solum gets it",
    "titleA": "Save your breath.",
    "titleB": "It read the screen.",
    "lead": "Solum sees what you’re working on, and every AI you use shares one memory of you.\nSo it already knows you, and your AI gets the work done.",
    "note": "We’ll email you when Solum opens on your devices. First beta on macOS, with Windows, Linux, iOS, and Android coming.",
    "compare": {
      "aria": "Without Solum, you keep explaining yourself to every AI. With Solum, it reads your screen, knows you from shared memory, and gets the work done.",
      "beforeTag": "The usual",
      "before": [
        {
          "who": "Every new chat",
          "say": "“For context, I’m working on…”"
        },
        {
          "who": "Copy and paste",
          "say": "Copy the email. Copy the doc. Paste both."
        },
        {
          "who": "Switching AIs",
          "say": "“As I told the other AI earlier…”"
        },
        {
          "who": "Moving it back",
          "say": "Copy the reply back where it belongs."
        }
      ],
      "afterTag": "With Solum",
      "afterBig": "“Already caught up.\nAlready handled.”",
      "afterNote": "Reads what’s open, knows you from every AI’s memory, and gets it done."
    },
    "cta": "Get on the list",
    "secondary": "Watch it catch on",
    "devices": "macOS · Windows · Linux · iOS · Android"
  },
  "vignette": {
    "label": "From screen to done",
    "title": "You opened your to-do list.\nThe work was already done.",
    "lead": "Solum sees what you’re working on and knows you from the memory all your AIs share, including how you did it last time. Then your AI finishes the job without a briefing.",
    "aria": "Three-step sequence: a launch to-do list is open, Solum recalls memories left by Claude Code, Codex, and Antigravity plus how the work was done before, and the AIs finish the remaining tasks without explanation.",
    "step1Tag": "01 · What you’re doing",
    "step1From": "To-do · Thursday launch",
    "step1Time": "9:10 am",
    "step1Msg": "Monday morning. Picking up where Friday stopped.",
    "step1Items": [
      "Confirm the checkout fix",
      "Finalize the homepage",
      "Reply to Dana about launch day"
    ],
    "step1Foot": "You haven’t said a word yet.",
    "step2Tag": "02 · Solum already knows",
    "step2ScreenLabel": "On screen",
    "step2ScreenText": "Thursday launch checklist",
    "step2Memories": [
      {
        "agent": "Claude Code",
        "text": "Launch confirmed for Thursday"
      },
      {
        "agent": "Codex",
        "text": "Checkout bug fixed on Friday"
      },
      {
        "agent": "Antigravity",
        "text": "Homepage locked on v2"
      },
      {
        "agent": "Last time",
        "text": "Launch replies: answer first, keep it short"
      }
    ],
    "step2Foot": "Whoever wrote it down, it remembers how you work.",
    "step3Tag": "03 · Done, no briefing",
    "step3Badge": "Your AIs handled it",
    "step3Items": [
      {
        "text": "Checkout fix confirmed",
        "by": "Codex"
      },
      {
        "text": "Homepage finalized on v2",
        "by": "Antigravity"
      },
      {
        "text": "Dana’s launch question, answered first",
        "by": "Claude Code"
      }
    ],
    "step3Foot": "You just look it over and move on.",
    "sharedLabel": "Shared with AI for this work",
    "sharedDetail": "1 open to-do list, 3 memories",
    "sharedLink": "Always visible"
  },
  "pain": {
    "title": "So smart.",
    "title2": "So clueless.",
    "lead": "It can ace the bar exam, yet forgets what you do for a living."
  },
  "form": {
    "emailLabel": "Email",
    "emailPlaceholder": "you@example.com",
    "platformsLabel": "Where do you want Solum?",
    "submit": "Save my spot",
    "sending": "Saving",
    "joined": "Got it. We’ll remember, and email you when your device is ready.",
    "already": "You’re already on the list. See? Remembered.",
    "invalid": "That email doesn’t look quite right.",
    "verify": "The spam check didn’t finish. Try again.",
    "limited": "Too many attempts. Try again in a few minutes.",
    "error": "That didn’t go through. Please try again.",
    "privacyNote": "We only use your email and devices to send Solum updates.",
    "privacyLink": "Privacy details",
    "honeypot": "Leave this field empty"
  },
  "moments": {
    "label": "In your day",
    "title": "It knows before you say a word.",
    "items": [
      {
        "time": "Monday, 9:00 am",
        "icon": "morning",
        "title": "You forgot where Friday ended.",
        "body": "Solum didn’t. Open your work and pick right up."
      },
      {
        "time": "Switch AIs",
        "icon": "afternoon",
        "title": "New tool. Same conversation.",
        "body": "What Claude Code decided, Codex and Antigravity already know."
      },
      {
        "time": "The way you work",
        "icon": "evening",
        "title": "How did we do this last time?",
        "body": "It remembers how past work got done, and picks up the same way next time."
      }
    ]
  },
  "features": {
    "label": "Features",
    "title": "And it does a few more tricks.",
    "items": [
      {
        "icon": "memory",
        "title": "One memory, every AI",
        "body": "Claude Code, Codex, and the rest read and write the same memory."
      },
      {
        "icon": "cursor",
        "title": "Quick write",
        "body": "Need a draft? Get it right at your cursor, without leaving the window."
      },
      {
        "icon": "voice",
        "title": "Voice mode",
        "body": "Say it out loud. It gets what you mean."
      },
      {
        "icon": "night",
        "title": "Nightly tidy-up",
        "body": "While you sleep, your memory gets sorted and cleaned up."
      },
      {
        "icon": "widget",
        "title": "Widgets",
        "body": "Your memory and to-dos, right on your phone’s home screen."
      }
    ]
  },
  "forest": {
    "label": "One memory",
    "title": "Tell one. They all know.",
    "body": "Claude Code, Codex, Antigravity, and your other agents share one local memory. Every entry is tagged with the agent that wrote it.",
    "shotAlt": "Solum memory screen in English",
    "shotCaption": "Solum shared memory (sample workspace)"
  },
  "trust": {
    "label": "Trust",
    "title": "Sees the screen.\nKeeps it quiet.",
    "body": "If an AI looks at your screen, you should always see what leaves it.",
    "points": [
      {
        "icon": "device",
        "title": "Stays on your device",
        "body": "Your memory lives on your computer. Telemetry stays off unless you opt in."
      },
      {
        "icon": "eye",
        "title": "You see what’s shared",
        "body": "See the exact screen context and memories sent to AI, every time."
      },
      {
        "icon": "free",
        "title": "Personal self-build free",
        "body": "Bring your own AI accounts. Personal, non-commercial self-builds from authorized source are free; official installers with updates may be offered separately."
      }
    ],
    "moreLink": "See how we protect your privacy"
  },
  "platforms": {
    "label": "Platforms",
    "title": "Starts on Mac.\nDoesn’t stop there.",
    "body": "The beta opens on macOS, with Windows, Linux, iOS, and Android on the way.",
    "items": [
      {
        "id": "macos",
        "name": "macOS",
        "status": "First beta",
        "primary": true
      },
      {
        "id": "windows",
        "name": "Windows",
        "status": "Coming soon",
        "primary": false
      },
      {
        "id": "linux",
        "name": "Linux",
        "status": "Coming soon",
        "primary": false
      },
      {
        "id": "ios",
        "name": "iOS",
        "status": "Coming soon",
        "primary": false
      },
      {
        "id": "android",
        "name": "Android",
        "status": "Coming soon",
        "primary": false
      }
    ]
  },
  "companies": {
    "label": "Teams & companies",
    "title": "Bring Solum to your team.",
    "body": "Personal, non-commercial self-builds from authorized source are free, and official installers may be offered separately. If your company or organization wants to use Solum (built from source or from an official installer), tell us a bit about your team.",
    "licenseLink": "Read license summary",
    "form": {
      "company": "Company or organization",
      "companyPlaceholder": "Acme Inc.",
      "name": "Your name",
      "namePlaceholder": "Alex Kim",
      "email": "Work email",
      "emailPlaceholder": "you@company.com",
      "size": "Team size",
      "sizes": [
        [
          "",
          "Choose one"
        ],
        [
          "1-10",
          "1–10"
        ],
        [
          "11-50",
          "11–50"
        ],
        [
          "51-200",
          "51–200"
        ],
        [
          "201-1000",
          "201–1,000"
        ],
        [
          "1000+",
          "1,000+"
        ]
      ],
      "message": "How would your team use Solum?",
      "messagePlaceholder": "Share a bit about your tools, platforms, or what you’re looking for.",
      "submit": "Send note",
      "sending": "Sending",
      "sent": "Thanks — we got your note and will reply by email.",
      "invalid": "Please check the highlighted fields.",
      "verify": "The spam check didn’t finish. Try again.",
      "limited": "Too many attempts. Try again in a few minutes.",
      "error": "That didn’t go through. Please try again.",
      "privacyNote": "We only use this to reply to your inquiry."
    }
  },
  "closing": {
    "title": "Enough explaining.\nLet it catch on.",
    "note": "Just leave your email. No life story required."
  },
  "footer": {
    "tagline": "Reads the screen. Knows you across your AIs. Gets it done.",
    "privacy": "Privacy",
    "license": "License",
    "github": "GitHub",
    "faq": "FAQ",
    "compare": "Compare",
    "docs": "Docs",
    "changelog": "Changelog"
  },
  "privacy": {
    "kicker": "Privacy & how it works",
    "title": "Your memories stay yours.",
    "updated": "Updated December 2026",
    "sections": [
      {
        "h": "What stays on your device",
        "p": [
          "Solum keeps your notes, tasks, meetings, chats, and memory in a local workspace folder on your computer. The background service (solumd) listens only on your machine.",
          "Your memory is stored as plain Markdown files you can open, edit, or back up in any editor. You can also bring in Obsidian or Notion notes and exported ChatGPT or Claude chats.",
          "The local database itself is not encrypted, so anyone who can read your files or an unencrypted backup can read it. Backups are encrypted once you set a passphrase.",
          "Searching your memory runs locally on your device and never leaves it."
        ]
      },
      {
        "h": "Screen context, AI tools, and what goes out",
        "p": [
          "Quick write, voice mode, and sync across your own devices are planned for upcoming builds and are not in the current build.",
          "Quick write is planned to use your OS Accessibility permission to read the context of the app you’re currently working in, combine it with relevant entries from your local memory, and draft or act right where your cursor is.",
          "Solum connects to the AI tools and accounts you already use — such as Claude Code, Codex, Antigravity, local Ollama models, and other compatible agents via Solum’s local MCP server. Each memory entry is tagged with the agent that wrote it.",
          "Context is sent to a cloud AI provider only when you run a request through your own account there. A model that runs on your own computer sends nothing over the network; a model on another host or a cloud service receives the request it is asked to answer. An in-app local log lists every request Solum itself sends to a model or tool — when it ran, which tool sent it, and the names, counts and sizes of the context included (the exact text is kept only when you switch that on). What a connected agent reads from Solum over MCP, and replies delivered through iMessage or Telegram, are not in that log."
        ]
      },
      {
        "h": "Platforms and sync",
        "p": [
          "The first desktop beta ships on macOS, followed by Windows and Linux desktop builds and iOS and Android companion apps paired with your computer.",
          "Sync across your own devices is designed around end-to-end encryption using a sync folder you already trust or direct device-to-device transfer — not a default Solum cloud."
        ]
      },
      {
        "h": "Usage and crash reports",
        "p": [
          "Telemetry and crash sharing are off by default and opt-in only. The Share anonymous usage data switch in Settings → Privacy & Security starts off, and turning it on is never a yes by itself: a separate explicit consent to field list version 1 must be given in this workspace. There is no place in the app to give that second yes yet; today only the local daemon's PUT /api/telemetry/consent records it. First-run setup asks no telemetry question. This build sends no usage data and no crash reports: there is no sender yet. The exact fields a future payload may carry, what is never sent, and how to turn it off or reset it are on the What Solum collects page."
        ]
      },
      {
        "h": "What this website stores",
        "p": [
          "When you join the waitlist, we store your email address, selected platforms, signup time, page language, referrer, source tag, and country metadata so we know which platforms to prioritize and can notify you at launch.",
          "When you send a company inquiry, we store your company, name, work email, team size, message, and the same time, page language, referrer, source tag, and country metadata so we can reply.",
          "We use Cloudflare Turnstile to block spam; Turnstile receives your IP address to run its check, and we keep a short-lived salted hash of your IP address for rate limiting. Fonts are self-hosted on this site, with no third-party analytics or tracking scripts. The language switcher sets a one-year solum_lang cookie that remembers English or Korean, and the appearance toggle stores your light or dark choice in this browser’s local storage. While headline versions are compared, a first-party cookie remembers which version you saw (A or B) for 180 days; page views are counted only as anonymous daily totals per version. When you join the waitlist, your sign-up record keeps the version you saw alongside your email so sign-ups can be counted per version.",
          "To inspect or delete anything you submitted, contact the owner on GitHub."
        ]
      }
    ]
  },
  "license": {
    "kicker": "License",
    "title": "Proprietary license",
    "lead": "A plain-language summary. The full license text included with Solum is the binding version.",
    "rows": [
      [
        "Personal self-build",
        "Where the source is made available by the owner, individuals may build from source and use their self-built copy free of charge for personal, non-commercial purposes."
      ],
      [
        "Official builds & updates",
        "Prebuilt, signed, packaged, or auto-updating official installers are not granted free under the source terms and may be offered separately (free or paid)."
      ],
      [
        "Companies & organizations",
        "Requires a separate prior written license, including work use by employees or contractors, regardless of whether Solum is built from source or installed from an official build."
      ],
      [
        "What is not allowed without permission",
        "Reselling, selling, redistributing, rebranding, repackaging, distributing unchanged or modified copies or paid/free bundles, or hosting Solum as a service to others."
      ],
      [
        "GitHub & third-party rights",
        "The source is public on GitHub; GitHub Terms of Service platform rights apply on GitHub only, and bundled third-party library and font licenses remain respected."
      ],
      [
        "Warranty",
        "Provided as is, without warranty."
      ]
    ],
    "contact": "For a company license, use the team inquiry form on the home page or contact the owner on GitHub.",
    "textLink": "Read the full license",
    "formLink": "Team inquiry form"
  },
  "about": {
    "title": "What Solum is today",
    "definition": "Solum is a local-first desktop workspace for one person. It keeps notes, tasks, projects, chats, meetings, and memory in a folder on your own computer, and lets the AI models and agents you already use work with them.",
    "status": "Solum is still in development. There is no public download, released version, or release date yet. Today it runs on macOS. The Mac app can record your screen once you switch it on in Settings → Privacy & Security, and it has Quick write at your cursor, spoken messages and a voice conversation in Home. A phone app for iPhone and Android is in the repository and built from source; sync between your own devices is built but switched off.",
    "license": "Personal, non-commercial self-builds from authorized source are free. Official installers may be offered separately, and companies and organizations need a separate prior written license.",
    "pageNote": "Overview of Solum, what works today, what is planned, and the waitlist.",
    "faqLink": "Questions and answers",
    "compareLink": "Compare with Notion and Obsidian"
  },
  "faq": {
    "kicker": "FAQ",
    "updated": "Checked against the current build on December 31, 2026",
    "items": [
      {
        "id": "what",
        "q": "What is Solum?",
        "a": [
          "Solum is a local-first desktop workspace for one person. It keeps notes, tasks, projects, chats, meetings, and memory in a folder on your own computer, and lets the AI models and agents you already use work with them.",
          "Other agents can search and read the same memory, and each entry shows who wrote it."
        ],
        "links": []
      },
      {
        "id": "download",
        "q": "Can I download Solum?",
        "a": [
          "Not yet. Solum is still in development, and there is no public download, released version, or release date. The first beta is planned for macOS. You can join the waitlist to hear when it opens."
        ],
        "links": [
          [
            "Join the waitlist",
            "/#waitlist"
          ]
        ]
      },
      {
        "id": "platforms",
        "q": "Which platforms does Solum run on?",
        "a": [
          "Today Solum is developed and run on macOS. Desktop builds for Windows and Linux, a web app, and apps for iOS and Android are planned and not available yet."
        ],
        "links": []
      },
      {
        "id": "price",
        "q": "How much does Solum cost?",
        "a": [
          "Personal, non-commercial self-builds from authorized source are free; official installers with automatic updates may be offered separately (free or paid). The AI accounts you connect are your own, and their providers set what those cost.",
          "Any use by or for a company or organization needs a separate prior written license, whether Solum is built from source or installed from an official build. That includes using it for work as an employee or contractor. To ask for one, contact the owner on GitHub."
        ],
        "links": [
          [
            "License summary",
            "/license/"
          ],
          [
            "Owner on GitHub",
            "https://github.com/hyungchulc"
          ]
        ]
      },
      {
        "id": "source",
        "q": "Is Solum open source?",
        "a": [
          "No. Solum is proprietary software and is not open source. Individuals may clone, build and modify the source locally for their own personal, non-commercial use, but it may not be redistributed, resold, or offered as a service without permission."
        ],
        "links": [
          [
            "Full license",
            "/license.txt"
          ]
        ]
      },
      {
        "id": "subscription",
        "q": "Does Solum work with my Claude or Codex subscription?",
        "a": [
          "Solum starts the official command-line tools installed on your computer: Claude Code, Codex, and Antigravity. Each one uses its own existing login, and Solum does not read its tokens. What your plan includes and allows is up to its provider."
        ],
        "links": []
      },
      {
        "id": "local",
        "q": "Can I use a local model, or work without a connection?",
        "a": [
          "Yes. Solum can use models that run on your computer through Ollama. Without a connection, your notes, records, memory, and search keep working, and so do local models. Cloud models and web lookups need a connection."
        ],
        "links": []
      },
      {
        "id": "data",
        "q": "Where is my data, and what leaves my computer?",
        "a": [
          "Your data is in a folder on your computer. The current build sends no usage or crash reports. When you ask a cloud model, your message and the context added to it go to that model’s provider, through your own account. Solum keeps a list of the requests it sends to models and tools. What a connected agent reads from Solum is not on that list.",
          "The local database is not encrypted, so anyone who can read your files can read it. Backups can be encrypted with a passphrase."
        ],
        "links": [
          [
            "Privacy and how it works",
            "/privacy/"
          ]
        ]
      },
      {
        "id": "screen",
        "q": "Does Solum see my screen?",
        "a": [
          "Yes, when you switch it on. On a Mac, the app keeps a picture of the window in front and the text in it every few seconds (10 unless you change that). It is off until you turn it on in Settings → Privacy & Security or in the empty timeline, where macOS asks for its own permission. Excluded apps and password fields are left out before a picture is taken. Captures stay in your workspace and appear in the timeline and in search; it takes no sound, no web address, and not the whole display. On Windows and Linux the app does not record the screen, and the timeline there shows captures imported from Reprise."
        ],
        "links": []
      },
      {
        "id": "agents",
        "q": "Can Claude Code, Codex, and other agents share Solum’s memory?",
        "a": [
          "Yes. Solum runs a local MCP server. Agents on your computer that support MCP can search and read memory and records, create records such as tasks, and propose new memory. A proposed memory waits until you approve it, and then shows which agent wrote it."
        ],
        "links": []
      },
      {
        "id": "import",
        "q": "Can I bring notes from Notion or Obsidian, and take them out again?",
        "a": [
          "Yes. Solum imports Markdown notes from an Obsidian vault or any folder, Notion’s “Markdown & CSV” export, and chats from the data exports of ChatGPT and Claude. Everything in a workspace can be exported again as Markdown, JSON, and your original files."
        ],
        "links": [
          [
            "Solum, Notion, and Obsidian compared",
            "/compare/"
          ]
        ]
      },
      {
        "id": "team",
        "q": "Does Solum sync between devices or work for teams?",
        "a": [
          "Not today. Solum is for one person on one computer. Sync between your own devices and use by teams are planned."
        ],
        "links": []
      },
      {
        "id": "languages",
        "q": "Which languages does Solum support?",
        "a": [
          "The app is in English, Korean, and Japanese. This website is in English and Korean."
        ],
        "links": []
      }
    ]
  },
  "compare": {
    "kicker": "Compare",
    "lead": "All three keep notes. They differ in where the notes live, who can work on them, and what AI does with them. Notion and Obsidian are finished products you can use today. Solum is still in development.",
    "checked": "Facts about Notion and Obsidian checked on their own pages on December 29, 2026. Prices and features change, so check there before you decide.",
    "aspect": "Topic",
    "tableTitle": "Side by side",
    "rows": [
      [
        "Can you use it today?",
        "No. In development, no public download yet. Runs on macOS.",
        "Yes. Mac, Windows, iOS, Android, and the web.",
        "Yes. macOS, Windows, Linux, iOS, and Android."
      ],
      [
        "Where notes live",
        "In a local database on your computer. Memory is Markdown files.",
        "On Notion’s servers, in the United States unless an Enterprise customer moves them. Pages can be downloaded for offline use in the apps.",
        "In a folder on your device, as Markdown files."
      ],
      [
        "Price",
        "Personal non-commercial self-builds from authorized source are free; official installers may be offered separately. Companies need a license.",
        "Free plan. Plus is listed at $10 and Business at $20 per seat and month. Enterprise on request.",
        "Free, also for work. Optional: Sync from $4 a month, Publish from $8 a month, and a commercial license at $50 per user and year."
      ],
      [
        "AI",
        "Uses the command-line tools you already have, such as Claude Code or Codex, or a local Ollama model.",
        "Notion AI and agents are built in. Business and Enterprise include credits; Free and Plus have a limited trial.",
        "None among its core plugins. The community makes plugins that add AI."
      ],
      [
        "Access for other AI agents",
        "Local MCP server. Agents can read, create records, and propose memory that you approve.",
        "Hosted MCP server. Connected apps can read and write pages.",
        "A command line and agent skills. Agents can also work on the files directly."
      ],
      [
        "Working together",
        "Not today. One person, one computer.",
        "Yes. Many people can edit a page at once, with comments.",
        "Shared vaults through the paid Sync."
      ],
      [
        "Sync between devices",
        "Planned, not available.",
        "Yes, through Notion’s servers.",
        "Paid Sync."
      ],
      [
        "Encryption",
        "The local database is not encrypted. Backups can be.",
        "In transit and at rest.",
        "Sync is end-to-end encrypted. Notes on the device are plain text files."
      ],
      [
        "Taking notes out",
        "Everything as Markdown, JSON, and original files.",
        "PDF, HTML, or Markdown and CSV.",
        "Notes are already Markdown files."
      ]
    ],
    "choices": [
      {
        "h": "Notion fits when",
        "p": "you work with other people on the same pages, want it on every device and in the browser, and are fine with your notes being on Notion’s servers."
      },
      {
        "h": "Obsidian fits when",
        "p": "you want your notes as plain files on your own devices, on every major system, in a finished app that is free to use, also at work."
      },
      {
        "h": "Solum may fit later when",
        "p": "you use several AI tools and want them to share one memory on your own computer, next to your notes, tasks, chats, and meetings. If you need something today, choose one of the other two. Notes from both can be imported into Solum."
      }
    ],
    "sourcesTitle": "Sources",
    "trademark": "Notion and Obsidian are products of their own companies. Solum is not affiliated with either company."
  },
  "docs": docs,
  "changelog": changelog,
  "notFound": {
    "title": "No memory of this page.",
    "body": "The link may have moved, or it never existed.",
    "link": "Back to Solum"
  }
};

export type Dict = typeof en;
