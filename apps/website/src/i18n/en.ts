export const en = {
  lang: "en",
  htmlLang: "en",
  otherLang: "ko",
  otherLangLabel: "한국어",
  otherLangName: "Switch to Korean",
  meta: {
    title: "Solum, one local memory for every AI agent you use",
    description:
      "Solum is a local-first desktop workspace for macOS. Your notes, tasks, meetings and memory live in one place on your computer, and Claude Code, Codex and other agents can read the same memory. Free for personal use.",
    privacyTitle: "Privacy and data",
    privacyDescription:
      "What Solum keeps on your computer, what goes to which AI service, and what this website stores when you join the waitlist.",
    licenseTitle: "License",
    licenseDescription:
      "Solum is free for individuals for personal, non-commercial use. Companies and organizations need a separate license.",
    notFoundTitle: "Page not found",
  },
  nav: {
    memory: "Memory",
    agents: "Agents",
    privacy: "Privacy",
    companies: "Companies",
    waitlist: "Join the waitlist",
    skip: "Skip to content",
    theme: "Switch appearance",
    home: "Solum home",
  },
  hero: {
    kicker: "A local-first desktop workspace for macOS",
    titleA: "One memory.",
    titleB: "Every agent reads from it.",
    lead:
      "Solum keeps your notes, tasks, meetings, chats and memory in one place on your Mac. Claude Code, Codex and the other agents you use can read that same memory, so you stop explaining yourself to each one.",
    note: "Not released yet. Leave your email and we will write when the Mac build is ready.",
    shotAlt: "Solum Memory view in English, light appearance, showing Memory Forest as the active memory",
    shotCaption: "The Memory view, from the current build. Sample workspace.",
  },
  form: {
    emailLabel: "Email",
    emailPlaceholder: "you@example.com",
    submit: "Join the waitlist",
    sending: "Sending",
    joined: "You are on the list. We will write when the Mac build is ready.",
    already: "This email is already on the list.",
    invalid: "That does not look like an email address.",
    verify: "The spam check did not pass. Please try again.",
    limited: "Too many tries. Please wait a few minutes.",
    error: "Something went wrong. Please try again later.",
    privacyNote: "We store your email only to tell you about Solum.",
    privacyLink: "What this site stores",
    honeypot: "Leave this field empty",
  },
  memory: {
    label: "Memory",
    title: "A forest, not a pile of chat logs.",
    body:
      "Memory in Solum is a set of Markdown pages arranged in layers, the way a memory forest is kept. Today's notes sit at the bottom. What stays true over time moves up, and changes to the upper layers wait for your approval.",
    body2:
      "You can use Memory Forest, an interlinked LLM Wiki, a folder of Markdown notes, or your own memory as a plugin. Pages are plain files, so you can open them in any editor.",
    layers: [
      { id: "01", name: "Overview", note: "the few things that hold everywhere" },
      { id: "02", name: "Long-term", note: "what stays settled about each subject" },
      { id: "03", name: "Mid-term", note: "a page per person, project or topic" },
      { id: "04", name: "Short-term", note: "details with their dates" },
      { id: "05", name: "Daily", note: "what happened today" },
    ],
    layersCaption: "The layers of a memory forest, top to bottom.",
    facts: [
      ["Search", "By words, by meaning, by structure, or a mix you can weight. Searching never leaves this computer."],
      ["Bring your notes", "Import Markdown from Obsidian, a Notion export, or any folder of notes, with a preview first."],
      ["Bring your chats", "Import your ChatGPT or Claude data export. Imported chats are marked, and nothing comes in twice."],
    ],
  },
  agents: {
    label: "Agents",
    title: "Use the AI you already pay for.",
    body:
      "Solum has no subscription and no model of its own to sell. It runs models through the command-line tools already installed and signed in on your Mac, or through a local Ollama.",
    runsTitle: "Answers in Solum today",
    runs: [
      ["Claude Code", "claude"],
      ["Codex", "codex"],
      ["Ollama", "local models"],
      ["Solum Local", "offline search, no model needed"],
    ],
    detectedTitle: "Detected, not run yet",
    detected: [
      ["Grok CLI", ""],
      ["Antigravity CLI", "agy"],
      ["Cursor CLI", ""],
    ],
    mcpTitle: "Other agents, through MCP",
    mcp:
      "Solum runs a local MCP server. An agent that connects to it can search and read your memory, records, timeline and meetings, and create records. Connections lists Grok Bot, Meta Muse, Pickle and a generic MCP agent.",
    auto: "Auto picks a model for each task and writes down why.",
  },
  workspace: {
    label: "Workspace",
    title: "The rest of your work lives next to the memory.",
    items: [
      ["One DB", "Tasks, notes, projects, meetings and dashboards in one local database, shown as a table, board, gallery, calendar or dashboard."],
      ["Meetings", "Record from the microphone, add a transcript, and summarize decisions and to-dos. The sound stays on your Mac."],
      ["Scheduler", "Nightly maintenance, retrieval checks and your own jobs, with a history of every run."],
      ["Rules", "Standing instructions for every model or for one, with version history and a preview of what a model gets."],
    ],
    shotAlt: "Solum One DB table view",
  },
  leaves: {
    label: "What leaves your computer",
    title: "See every request that went out.",
    body:
      "When Solum asks a model something, the request goes through that model's own tool to its provider, under that provider's terms. Solum writes down each one: when, which program, where it ran, what was included and how much. The list stays on your computer. You can filter it, export it or delete it.",
    body2:
      "Local Ollama calls are marked as staying on this computer. Solum itself has no server that receives your work.",
    logTitle: "What leaves your computer",
    logNote: "Illustration of the in-app list.",
    cols: ["Time", "Task", "Program", "Where", "Included"],
    rows: [
      ["09:12", "Chat", "claude", "Anthropic", "Your message, 3 memory pages"],
      ["09:40", "Meeting summary", "Ollama", "This computer", "Transcript"],
      ["11:05", "Web lookup", "codex", "OpenAI", "Your message, web search on"],
      ["14:22", "Nightly maintenance", "claude", "Anthropic", "2 daily notes"],
    ],
    shotAlt: "Solum Security view with privacy exclusions and the provenance gate",
    shotCaption: "Privacy exclusions keep chosen apps and notification text out before anything is stored.",
  },
  privacyTeaser: {
    title: "Plain about data.",
    body: "The privacy page lists what stays on your Mac, what each AI tool receives, and what this website stores.",
    link: "Read the privacy and data page",
  },
  companies: {
    label: "Companies",
    title: "Free for people. Licensed for companies.",
    body:
      "Individuals can use Solum free for personal, non-commercial use. Use by or for a company or organization needs a separate license. Tell us about your team and we will get back to you.",
    planned:
      "Planned for teams: a central company server that people ask through Slack or Teams, where each answer only uses what the person asking is allowed to see.",
    licenseLink: "Read the license summary",
    fields: {
      company: "Company",
      name: "Your name",
      email: "Work email",
      teamSize: "Team size",
      teamSizePlaceholder: "Choose",
      message: "What would you use Solum for?",
      submit: "Send inquiry",
      sending: "Sending",
    },
    sent: "Thank you. Your inquiry is saved, and we will reply by email.",
    invalid: "Please check the marked fields.",
  },
  faq: {
    label: "Questions",
    title: "Short answers.",
    items: [
      ["What is Solum?", "Solum is a local-first desktop workspace for macOS. It keeps notes, tasks, projects, chats, meetings and memory in one local database, and lets AI models work with them through their own command-line tools."],
      ["Does Solum need a subscription?", "No. Solum runs models through the Claude Code or Codex CLI you are already signed in to, or a local Ollama. You pay those providers only what you already pay them, if anything."],
      ["Where is my data stored?", "On your computer, in a workspace folder. Solum's background service listens only on your own computer."],
      ["Is Solum open source?", "No. Solum is proprietary software. It is free for individuals for personal, non-commercial use."],
      ["Which platforms are supported?", "macOS first. Windows, Linux and mobile apps are planned."],
      ["Can other agents use Solum's memory?", "Yes. Solum has a local MCP server that agents can use to search and read memory, records, the timeline and meetings."],
    ],
  },
  footer: {
    tagline: "One local memory for every agent you use.",
    privacy: "Privacy and data",
    license: "License",
    github: "Contact on GitHub",
    fonts: "Set in Inter and Pretendard.",
  },
  privacy: {
    kicker: "Privacy and data",
    title: "What stays, what leaves, and where.",
    updated: "Written from the current build and the open plans, December 2026. It will be updated before release.",
    sections: [
      {
        h: "On your computer",
        p: [
          "Your notes, tasks, projects, chats, meetings, recordings, transcripts and memory are stored in a workspace folder on your computer, unencrypted today. An optional encrypted vault is in progress.",
          "Solum's background service listens only on your own computer and refuses requests from other websites.",
          "Privacy exclusions remove chosen apps and notification text before anything is stored. Actions that send or change things outside Solum only run when you asked for them directly or approved a plan.",
        ],
      },
      {
        h: "What goes to AI services",
        p: [
          "When you ask a model, Solum runs that model's command-line tool on your Mac, and the tool sends the request to its provider. That can include your message, earlier turns of the chat, and the memory pages, records or files Solum picked for the answer. The provider handles it under its own terms.",
          "Local Ollama models run on your computer. Web lookup, which you switch on per chat, sends search queries out through Claude or Codex.",
          "The in-app list \"What leaves your computer\" records every model request and tool call: when, which program, where it ran, what was included and how much. It stays on your computer.",
        ],
      },
      {
        h: "Usage and crash reports",
        p: [
          "The current build sends no usage or crash reports.",
          "A later version plans anonymous usage and crash reports, asked during first setup with two equal choices and nothing pre-selected. Nothing is sent until you answer, and you can change the choice any time in Settings. The planned fields are a random install ID, the Solum version, the OS and chip type, language, and crash reports with file paths cleaned of user names. Never names, emails, notes, chats, memory or prompts. The final list will be published here before it ships.",
        ],
      },
      {
        h: "This website",
        p: [
          "This site uses no analytics, no advertising and no tracking cookies.",
          "If you join the waitlist, we store your email, the page language, the page that referred you (without its query string), a source tag if the link had one, a coarse country from the network, and the time. We use it only to tell you about Solum.",
          "If you send a company inquiry, we store the company, your name, work email, team size, message, and the same context fields, to reply to you.",
          "To stop spam, the forms use Cloudflare Turnstile, and we keep a short-lived counter keyed by a scrambled version of your IP address. The site is hosted by Cloudflare, which processes requests as the host.",
          "Fonts are served from this site. No font or script is loaded from other companies, except the Turnstile check on the forms.",
          "To see or delete what you sent, contact the owner on GitHub.",
        ],
      },
    ],
  },
  license: {
    kicker: "License",
    title: "Free for personal use.",
    lead: "This is a plain summary. The license text that comes with the app is the one that counts.",
    rows: [
      ["Individuals", "Free, for your own personal, non-commercial use."],
      ["Companies and organizations", "Need a separate written license, including use by an employee or contractor for work."],
      ["Not allowed without permission", "Copying or redistributing the app, modifying it, reverse engineering it, selling or renting it, or offering it as a service to others."],
      ["Third-party parts", "Included software and fonts keep their own licenses."],
      ["Warranty", "Provided as is, without warranty."],
    ],
    contact: "To ask for a company license, use the company form or contact the owner on GitHub.",
    formLink: "Company form",
  },
  notFound: {
    title: "This page is not here.",
    body: "The link may be old. The home page has the waitlist.",
    link: "Go to the home page",
  },
};

export type Dict = typeof en;
