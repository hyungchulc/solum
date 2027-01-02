// @solum/core re-exports each domain from its own barrel (`<domain>/index.ts`); the files of the root stay here.
// Put a new module in the barrel of its domain instead of adding a line beside another domain's, so two changes rarely
// meet in the same list (#473).

export * from "./types.js";
export * from "./texts.js";
export * from "./languages.js";
export { mediaType } from "./mediaType.js";
export * from "./notices.js";
export * from "./pluginSource.js";
export * from "./includedPlugins.js";
export * from "./doctorReport.js";
export * from "./problemReport.js";
export { openPlain, openPlainSync, READ_NOW } from "./openPlain.js";
export { endTree, inGroup } from "./processTree.js";
export { startProgram } from "./startProgram.js";

export * from "./activity/index.js";
export * from "./adapters/index.js";
export * from "./agentHistory/index.js";
export * from "./appPlugins/index.js";
export * from "./backup/index.js";
export * from "./calendar/index.js";
export * from "./captions/index.js";
export * from "./capture/index.js";
export * from "./connectors/index.js";
export * from "./db/index.js";
export * from "./extensions/index.js";
export * from "./files/index.js";
export * from "./incognito/index.js";
export * from "./meetings/index.js";
export * from "./memory/index.js";
export * from "./models/index.js";
export * from "./onboarding/index.js";
export * from "./privacy/index.js";
export * from "./profiles/index.js";
export * from "./recovery/index.js";
export * from "./reminders/index.js";
export * from "./removal/index.js";
export * from "./reprise/index.js";
export * from "./scheduler/index.js";
export * from "./security/index.js";
export * from "./settings/index.js";
export * from "./shortcuts/index.js";
export * from "./sync/index.js";
export * from "./team/index.js";
export * from "./telemetry/index.js";
export * from "./timeline/index.js";
export * from "./transfer/index.js";
export * from "./updates/index.js";
export * from "./widgets/index.js";
