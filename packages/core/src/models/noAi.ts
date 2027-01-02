/** What Home says instead of an answer when no AI could give one: there is none, Solum Local was picked, or Solum found nobody who could. */
export const NO_AI_TEXTS = {
  none: "No AI is connected yet. Connect one and I can answer.",
  picked: "Solum Local is chosen here, and it cannot answer questions. Choose an AI and I can answer.",
  nobody: "None of your AIs could answer this time. Open “Answer details” to see why, then choose one and ask again.",
} as const;
