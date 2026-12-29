import type { APIRoute } from "astro";
import { SITE_URL, OWNER_GITHUB } from "../site.config.mjs";

// A short, factual summary for AI assistants and agents (#176).
export const GET: APIRoute = () => {
  const text = `# Solum

> Solum is a local-first desktop workspace (an "agent OS") for macOS. It keeps notes, tasks, projects, chats, meetings and memory in one local database, and lets AI models work with them through their own command-line tools.

Solum is proprietary software, not open source. It is free for individuals for personal, non-commercial use. Use by or on behalf of a company or organization requires a separate license; companies can use the contact form on the site or reach the owner on GitHub (${OWNER_GITHUB}).

## Key facts

- Local-first: data is stored in a workspace folder on the user's computer. The background service listens only on the user's own computer.
- No Solum subscription. Models run through the user's own installed and signed-in Claude Code (claude) or Codex (codex) CLI, or a local Ollama. Solum Local is a built-in offline search that needs no model.
- The Grok, Antigravity (agy) and Cursor CLIs are detected but not run yet.
- Memory: Memory Forest (default, layered Markdown pages), LLM Wiki, a folder of Markdown notes, or a custom memory plugin.
- Other agents can search and read memory, records, the timeline and meetings through Solum's local MCP server, and create records.
- "What leaves your computer": an in-app list of every model request and tool call, with when, which program, where it ran, and what was included. The list stays on the computer.
- The current build sends no usage or crash reports. Opt-in anonymous reports asked during first setup are planned.
- Platforms: macOS first. Windows, Linux and mobile apps are planned. Not released yet; the website has a waitlist.
- Languages: English, Korean and Japanese in the app; English and Korean on this website.

## Pages

- [Home](${SITE_URL}/): overview and waitlist
- [Privacy and data](${SITE_URL}/privacy/): what stays on the computer, what goes to AI services, what this website stores
- [License](${SITE_URL}/license/): license summary
- [한국어](${SITE_URL}/ko/): Korean home page
`;
  return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8" } });
};
