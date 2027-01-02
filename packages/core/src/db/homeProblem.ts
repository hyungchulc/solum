import { limitText, saysLimit } from "../models/limits.js";
import { SOLUM_TEXTS, type SolumText } from "../texts.js";

const known: ReadonlySet<string> = new Set(SOLUM_TEXTS);
const noAnswer: SolumText = { key: "It returned no answer." };
const signedOut: SolumText = { key: "It is not signed in." };

/** A model's diagnostic can contain the prompt, program output and local paths, even when
 * wrapped in Solum's own words about whom it asked. Only Solum's keys describe a failed turn. */
export function homeProblem(problem: string | SolumText): SolumText {
  if (typeof problem === "string") {
    if (known.has(problem) && !problem.includes("{")) return { key: problem as SolumText["key"] };
    return /\b(?:not (?:logged|signed) in|login required|please (?:log|sign) in|authentication required|unauthorized)\b/i.test(problem) ? signedOut : saysLimit(problem) ? limitText({}) : noAnswer;
  }
  if (!known.has(problem.key)) return noAnswer;
  const params: NonNullable<SolumText["params"]> = {};
  for (const [name, value] of Object.entries(problem.params ?? {})) {
    if (!problem.key.includes("{"+name+"}")) continue;
    if (Array.isArray(value)) params[name] = value.map(homeProblem);
    else if (typeof value === "object" || name === "reason" || name === "reasons") params[name] = homeProblem(typeof value === "number" ? String(value) : value);
    else if (typeof value === "string" && (name === "path" || /[\r\n\/\\]/.test(value))) return noAnswer;
    else params[name] = value;
  }
  return { key: problem.key, ...(problem.params && { params }) };
}
