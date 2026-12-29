import { join } from "node:path";

/**
 * The free models of OpenCode, which need no account, with what OpenCode itself says about their use of a request. Read on
 * 2026-12-29, see docs/research/cli-programs.md. Only these are offered: one that is new there can have any terms. Left out are the two
 * Nemotron models, because their terms forbid personal data, and Jev, which writes no text.
 */
export const OPENCODE_MODELS = {
  "deepseek-v4.1-flash-free": { name: "DeepSeek V4.1 Flash", terms: "not_kept" },
  "hy4-flash-free": { name: "Hy4.1 Flash", terms: "not_kept" },
  "mimo-v2.6-flash-free": { name: "MiMo V2.6 Flash", terms: "not_kept" },
  "muse-ember-1.1-free": { name: "Muse Ember 1.1", terms: "kept" },
  "big-pickle": { name: "Big Pickle", terms: "learns" },
  "tidepool-alpha-free": { name: "Tidepool Alpha", terms: "learns" },
  "iceman-free": { name: "Iceman", terms: "learns" },
  "flint-v1.1-free": { name: "Flint 1.1", terms: "learns" },
} as const;

export const OPENCODE_NOTES = {
  not_kept: "Free through OpenCode 2, without an account. It receives your message and matching notes. OpenCode says that the provider keeps nothing of them and does not train on them.",
  kept: "Free through OpenCode 2, without an account. It receives your message and matching notes. OpenCode says that they are kept for 30 days and not used for training.",
  learns: "Free through OpenCode 2, without an account. It receives your message and matching notes. OpenCode says that they may be used to improve the model.",
} as const;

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
 * OTEL_ go too, because OpenCode would send its logs and traces there. The database with the sessions is in memory, and logs, state and
 * temporary files go away with the folder of the run. The cache stays, because it holds only the list of models and helper programs.
 */
export const openCodeEnv = (cwd: string): Record<string, string> => ({
  OPENCODE_CONFIG_DIR: join(cwd, "config"), OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DB: ":memory:",
  XDG_CONFIG_HOME: join(cwd, "config"), XDG_DATA_HOME: join(cwd, "data"), XDG_STATE_HOME: join(cwd, "state"),
  TMPDIR: cwd, TMP: cwd, TEMP: cwd,
});
