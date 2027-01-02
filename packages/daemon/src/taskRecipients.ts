import {
  accountIn, atAccount, connectedPrograms, detectAvailableModels, getSettings, hasLearnConsent, isLanguageModel, modelsHere, namedModelRows, placeOf, programOrder, recentAgyCatalog, taskProgramOf, withSignIns,
  type ModelProviderInfo, type OneDb, type TaskProgram, type TaskRecipient,
} from "@solum/core";

/** What else the user could call a program, for whoever plans. */
const MAKERS: Partial<Record<TaskProgram, string>> = { claude: "Anthropic", codex: "OpenAI, GPT", agy: "Google, Gemini", grok: "xAI", "cursor-agent": "xAI", ollama: "on this computer" };
const called = (program: TaskProgram, name: string) => MAKERS[program] ? `${name} (${MAKERS[program]})` : name;

/** What is on this computer. Nobody is asked anything, and a program that has said that nobody is signed in counts as absent. */
export async function aiHere(db: OneDb) {
  const installed = withSignIns(db, await detectAvailableModels());
  return { installed, exact: await namedModelRows(installed), here: await modelsHere(db, installed) };
}

/** The models on this computer. One that the user names, or a Task that is to stay here, finds them also when Solum may not choose them by itself. */
export const recipientsHere = (here: readonly string[]): TaskRecipient[] => here.filter((id) => taskProgramOf(id) === "ollama" && isLanguageModel({ id, kind: "local" }))
  .map((id) => ({ id, name: called("ollama", id.slice("ollama/".length)), destination: { model: id, place: { at: "here" } }, efforts: [] }));

/**
 * Everybody who can do a part of a Task: each connected program with its models, and the models on this computer, but nobody that the user
 * has switched off. Those in the user's own list come first, in its order, and only there an account counts that is not the chosen one.
 */
export async function taskRecipients(db: OneDb, { installed, here }: { installed: readonly ModelProviderInfo[]; here: readonly string[] }): Promise<TaskRecipient[]> {
  const { models } = getSettings(db), { learnsConsent } = models, found: TaskRecipient[] = [];
  const logins = new Set(programOrder(models, connectedPrograms(installed)).flatMap((id) => {
    const program = taskProgramOf(id), own = accountIn(id);
    return program ? [atAccount(own ? `${own.program}@${own.account}` : program)] : [];
  }));
  for (const login of logins) {
    const program = taskProgramOf(login)!;
    if (program === "ollama") { found.push(...recipientsHere(here)); continue; }
    const all = installed.filter((model) => model.available && taskProgramOf(model.id) === program);
    if (!all.length) continue;
    if (program === "opencode") {
      for (const { id, name, learns } of all) if (!learns || hasLearnConsent(learnsConsent, id)) found.push({ id, name, destination: { model: id, place: await placeOf(id) }, efforts: [] });
      continue;
    }
    const place = await placeOf(login);
    if (place.at !== "provider") continue;
    const named = program === "agy" ? recentAgyCatalog().map(({ model, label }) => ({ id: `agy/${model}`, name: label ?? model, efforts: [] }))
      : (await namedModelRows(all, { at: login })).filter(({ serviceTier }) => !serviceTier);
    for (const { id, name, efforts } of [{ id: program, name: called(program, place.name), efforts: undefined }, ...named]) {
      const model = login + id.slice(program.length);
      found.push({ id: model, name, destination: { model, place }, ...(efforts && { efforts }) });
    }
  }
  return found;
}
