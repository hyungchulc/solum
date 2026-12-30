/**
 * The free models of OpenCode, which need no account, with what OpenCode itself says about their use of a request. Read on
 * 2026-12-29, see docs/research/cli-programs.md. Only these are offered: one that is new there can have any terms. Left out are the two
 * Nemotron models, because their terms forbid personal data, and Jev, which writes no text.
 *
 * This file has no Node import: the settings of the desktop app read it too.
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

/** The version of the terms of OpenCode that a yes to one of its models which may learn was given for. New terms, new version. */
export const OPENCODE_TERMS_VERSION = "2026-12-29";

/** The ids of the OpenCode models whose terms say that what is sent to them may be used to improve the model. */
export const OPENCODE_LEARNS: readonly string[] = Object.entries(OPENCODE_MODELS)
  .filter(([, model]) => model.terms === "learns").map(([name]) => `opencode/${name}`);

/** Whether the user has agreed to the terms as they are now, for this exact model. An empty or older version does not count. */
export const hasLearnConsent = (consent: Record<string, string> | undefined, id: string): boolean => consent?.[id] === OPENCODE_TERMS_VERSION;

/** Whether this is a model whose terms say that what is sent to it may be used to improve it. */
export const isLearnModel = (id: string): boolean => OPENCODE_LEARNS.includes(id);
