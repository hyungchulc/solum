/** Something that the first-run agent-history bootstrap refuses. The message is for the user. */
export class AgentHistoryError extends Error {}

/**
 * The source files, the choice or the Memory Forest are not the ones the preview was made for. Nothing was staged or
 * handed over: a new preview has to be looked at first.
 */
export class StaleAgentHistoryError extends AgentHistoryError {}
