/**
 * The programs of models that may get something from an incognito chat or session, because their documentation says how a run leaves no
 * history: Claude by --no-session-persistence and CLAUDE_CODE_SKIP_PROMPT_HISTORY, Codex by --ephemeral. Grok saves every run as a session,
 * and Antigravity lists saved conversations, and neither documents a switch against that. A new program is not on the list until it has one.
 */
export const FORGETTING_CLIS: readonly string[] = ["claude", "codex"];
