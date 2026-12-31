import { join, parse } from "node:path";

export { hasLearnConsent, isLearnModel, OPENCODE_LEARNS, OPENCODE_MODELS, OPENCODE_NOTES, OPENCODE_TERMS_VERSION } from "./openCodeTerms.js";

const DENY_ALL = [{ action: "*", resource: "*", effect: "deny" }];

/**
 * The whole configuration of a run. A rule that denies every action takes all tools away from the model. The policies say it again, and
 * keep out servers, skills and plugins that an account or another folder could bring. Nothing in it comes from a request, because
 * OpenCode fills in {file:…} and {env:…} in this file.
 */
export const OPENCODE_CONFIG = JSON.stringify({
  update: "disable", share: "disabled", snapshots: false, compaction: { auto: false },
  permissions: DENY_ALL,
  policies: [
    { action: "provider.use", resource: "*", effect: "deny" }, { action: "provider.use", resource: "opencode", effect: "allow" },
    ...["tool.use", "mcp.use", "skill.use", "plugin.use", "websearch.use"].map((action) => ({ action, resource: "*", effect: "deny" })),
  ],
  default_agent: "solum",
  agents: {
    solum: { mode: "primary", system: "Follow the instructions at the start of the message.", permissions: DENY_ALL },
    // It would send the message to a second model, which can have other terms.
    title: { disabled: true },
  },
});

/**
 * Takes the place of every OPENCODE_ variable of the user, so that no account, server or configuration of theirs is used. Those of
 * OTEL_ go too, because OpenCode would send its logs and traces there. The home folder and every cache, config, state and temporary
 * folder are inside the folder of the run, so the user's own files are not read or written. The database with the sessions is in
 * memory. The other variables of the user are not passed at all (see `sealed` in providers.ts): no API key, token, proxy or SSH agent.
 */
export const openCodeEnv = (cwd: string): Record<string, string> => ({
  OPENCODE_CONFIG_DIR: join(cwd, "config"), OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DB: ":memory:",
  HOME: join(cwd, "home"), USERPROFILE: join(cwd, "home"), APPDATA: join(cwd, "config"), LOCALAPPDATA: join(cwd, "data"),
  // Windows says the home folder in two parts as well, and Node adds those of the user when they are not given.
  ...(process.platform === "win32" && { HOMEDRIVE: parse(cwd).root.slice(0, 2), HOMEPATH: join(cwd, "home").slice(2) }),
  XDG_CONFIG_HOME: join(cwd, "config"), XDG_DATA_HOME: join(cwd, "data"), XDG_STATE_HOME: join(cwd, "state"), XDG_CACHE_HOME: join(cwd, "cache"),
  TMPDIR: cwd, TMP: cwd, TEMP: cwd,
});
