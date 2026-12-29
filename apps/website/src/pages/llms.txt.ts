import type { APIRoute } from "astro";
import { SITE_URL, OWNER_GITHUB } from "../site.config.mjs";

// A short, factual summary for AI assistants and agents (#176).
export const GET: APIRoute = () => {
  const text = `# Solum

> Solum is a local-first desktop AI workspace. It sees what you are working on and knows you through one local memory shared across Claude Code, Codex, Antigravity, and other AI agents, including how you did past work, so your AI gets the work done without you explaining.

Solum is proprietary software, not open source. Where the source is made available by the owner, individuals may build from source for personal, non-commercial use free of charge; official prebuilt, signed, or auto-updating installers may be offered separately under separate terms (free or paid). Use by or on behalf of a company or organization requires a separate prior written license regardless of build method; unauthorized resale, rebranding, repackaging, or redistribution is prohibited. Companies can use the contact form on the site or reach the owner on GitHub (${OWNER_GITHUB}).

## Key facts

- Screen-aware and knows you: reads the current app's context via OS Accessibility and combines it with relevant entries from your local memory, so your AI agents carry out the work without you re-explaining.
- Features include Quick write (drafts or acts right at your cursor), voice mode, a nightly memory tidy-up, and widgets.
- Local-first shared memory: notes, tasks, meetings, chats, and memory are stored in a local workspace folder on the user's own computer. Claude Code, Codex, Antigravity, local Ollama models, and other compatible agents share one memory via Solum's local MCP server, with each entry tagged by the agent that wrote it.
- Shared in plain sight: data stays on the device, and an in-app local log lists every request Solum itself sends to a model or tool — when it ran, which tool sent it, and the names, counts and sizes of the context included (the exact text is kept only when switched on). What connected agents read from Solum over MCP is not in that log.
- Platforms: macOS desktop beta ships first. Windows and Linux desktop builds, iOS and Android companion apps paired with your solumd, and end-to-end encrypted sync across your own devices are on the roadmap.
- Waitlist: not released yet; visitors can leave their email and select the platforms they use (macOS, Windows, Linux, iOS, Android).
- Telemetry: the current build sends no usage or crash reports; opt-in anonymous reports asked at onboarding are planned.
- Languages: English, Korean, and Japanese in the app; English and Korean on this website.

## Pages

- [Home](${SITE_URL}/): overview and waitlist
- [Privacy and how it works](${SITE_URL}/privacy/): what stays on your device, screen context and AI connections, what goes out, and what this website stores
- [License](${SITE_URL}/license/): license summary
- [한국어 홈](${SITE_URL}/ko/): Korean home page
- [개인정보와 동작 방식](${SITE_URL}/ko/privacy/): Korean privacy page
- [라이선스](${SITE_URL}/ko/license/): Korean license summary
`;
  return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8" } });
};
