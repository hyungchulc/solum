// What extensions of @solum/core offers, one folder to one file so two domains do not touch the same export list.
export * from "./extensions.js";
export * from "./agentEntries.js";
export { AGENT_CLIS, CLI_IDS, OWN_CLIS, OWN_CLI_NAMES, type CliId, type CliPlace, type OwnCli } from "./clis.js";
export { ServerSources, SourceError, OFFICIAL_PLACES, type ServerDraft, type ServerSource, type SourcePlaces } from "./sources.js";
export type { SecretRef, ServerSpec } from "./server.js";
export * from "./skills.js";
export { SKILL_FOLDERS, type SkillFolderId } from "./skillFolders.js";
export { checkedSource, GITHUB, SkillSources, type SkillFinds, type SkillPlaces, type SkillSource } from "./skillSources.js";

