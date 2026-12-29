import type { APIRoute } from "astro";
import { SITE_URL, OWNER_GITHUB } from "../site.config.mjs";

// A short, factual summary for AI assistants and agents (#176).
export const GET: APIRoute = () => {
  const text = `# Solum

> Solum is a local-first AI memory and personal workspace. It remembers what you see and do on your computer in one shared local memory, so Claude Code, Codex, local models, and other AI agents you use already know your context.

Solum is proprietary software, not open source. It is free for individuals for personal, non-commercial use. Use by or on behalf of a company or organization requires a separate license; companies can use the contact form on the site or reach the owner on GitHub (${OWNER_GITHUB}).

## Key facts

- Local-first AI memory: notes, tasks, meetings, chats, and memory are stored in a local workspace folder on the user's own computer. The background service (solumd) listens only locally.
- Shared memory across AI tools: works with the user's own installed and signed-in AI tools (such as Claude Code, Codex, or local Ollama), plus other compatible agents via Solum's local MCP server. Chats exported from ChatGPT or Claude can be imported.
- Shared in plain sight: an in-app local log shows every outbound AI request, when it ran, which tool sent it, and what was included.
- Platforms: macOS desktop beta ships first. Windows and Linux desktop builds, iOS and Android companion apps paired with your solumd, and end-to-end encrypted sync across your own devices are on the roadmap.
- Waitlist: not released yet; visitors can leave their email and select the platforms they use (macOS, Windows, Linux, iOS, Android).
- Telemetry: the current build sends no usage or crash reports; opt-in anonymous reports asked at onboarding are planned.
- Languages: English, Korean, and Japanese in the app; English and Korean on this website.

## Pages

- [Home](${SITE_URL}/): overview and waitlist
- [Privacy and how it works](${SITE_URL}/privacy/): what stays on your device, how AI tools connect, what goes out, and what this website stores
- [License](${SITE_URL}/license/): license summary
- [한국어 홈](${SITE_URL}/ko/): Korean home page
- [개인정보와 동작 방식](${SITE_URL}/ko/privacy/): Korean privacy page
- [라이선스](${SITE_URL}/ko/license/): Korean license summary
`;
  return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8" } });
};
