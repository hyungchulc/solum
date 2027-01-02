/** In which language a piece of a sound was understood, and how surely, from 0 to 1. */
export interface Heard { language: string; confidence: number }
/** What the helper says to one piece of a sound in one language. */
export interface Verdict { status?: unknown; code?: unknown; confidence?: number; spokenMs?: number }

/** So surely is a language understood that is really spoken. */
const SURE = 0.6;
/** A piece that is this much less sure than the one before can be in another language. */
const LESS = 0.15;
/** Without any certainty, how much of the sound became words still says something. */
const UNSURE = 0.01;
/** These are about one language or one piece. Everything else is the same in all of them, such as that macOS does not let Solum listen. */
const OF_A_LANGUAGE: ReadonlySet<unknown> = new Set(["recognitionFailed", "emptyTranscript", "invalidLocale", "unavailable", "onDeviceUnsupported", "transcriptTooLarge"]);

/**
 * Hears a piece in the language of the one before for as long as that goes well, and else in all of them. They get the same sound, so the one
 * that understands the most of it the most surely is the one that is spoken.
 */
export async function hearIn<V extends Verdict>(languages: readonly string[], before: Heard | undefined, hear: (language: string) => Promise<V>): Promise<{ verdict: V; heard?: Heard }> {
  const kept = before && languages.includes(before.language) ? before : undefined;
  let best: { verdict: V; heard?: Heard } | undefined, most = -1;
  for (const language of kept ? [kept.language, ...languages.filter((one) => one !== kept.language)] : languages) {
    const verdict = await hear(language), { status, code, confidence = 0, spokenMs = 0 } = verdict;
    if (status !== "transcribed") {
      if (status !== "timedOut" && !(status === "failed" && OF_A_LANGUAGE.has(code))) return { verdict };
      best ??= { verdict };
      continue;
    }
    const heard = { language, confidence };
    if (language === kept?.language && confidence >= Math.max(SURE, kept.confidence - LESS)) return { verdict, heard };
    const understood = spokenMs * (confidence || UNSURE);
    if (understood > most) { most = understood; best = { verdict, heard }; }
  }
  return best!;
}
