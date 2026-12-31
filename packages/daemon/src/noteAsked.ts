import { MAX_NOTE, wordsFrom } from "./homeChanges.js";

/**
 * What a message asks to keep as a note, told by its form alone, for a turn that no AI elsewhere may judge: none is connected, or the
 * chat stays on this computer. It knows few forms on purpose. The request has to open the message or close it as a quotation, so a
 * question about notes, a pasted text that has such words in it and "find it and note it down" are none of these.
 */
const EN_ASK = String.raw`(?:(?:please|can you|could you|would you|will you)[,\s]+)*`;
const EN_NOTE = String.raw`(?:(?:make|take|save|write|add|create)\s+(?:me\s+)?(?:a|this|the following)\s+(?:quick\s+|short\s+|new\s+)?note(?:\s+down)?|note\s+(?:this|the following)(?:\s+down)?|note\s+down|jot\s+(?:this\s+)?down|save\s+(?:this|the following)\s+as\s+a\s+note|note\s+to\s+self)`;
const EN_MAKE = String.raw`(?:make|take)\s+a\s+(?:quick\s+|short\s+)?note`;
const KO_DO = String.raw`(?:메모|노트)(?:를|을|로|에)?\s*(?:좀\s*|하나\s*)?(?:저장\s*해|추가\s*해|기록\s*해|해|남겨|적어)\s*`;
const KO_END = String.raw`(?:줘요?|주세요|주십시오|주라|줄래요?|주시겠어요|주실래요|둬요?|두세요|놔요?)`;
const JA_DO = String.raw`(?:メモ|ノート)(?:に|を|として)?(?:保存して|追加して|して|書いて|残して|取って|とって)(?:おいて)?(?:ください|下さい|くれますか|もらえますか|くれ)?ね?`;
/** A colon, a comma or a new line, so that the request itself is over. */
const THEN = String.raw`\s*(?:[:：,，、.。!！~]+\s*|\n\s*)`;
const FORMS: readonly RegExp[] = [
  new RegExp(String.raw`^${EN_ASK}${EN_NOTE}\s*(?:[:：]\s*|\n\s*)(?<words>.+)$`, "isu"),
  // "Make a note that explains ..." asks for something to be written, and "a note to the team" is a letter.
  new RegExp(String.raw`^${EN_ASK}${EN_MAKE}\s+that\s+(?<words>(?:the|this|these|my|our|his|her|their|i|i'm|we|you|he|she|it|it's|they|there|today|tomorrow)\s.+)$`, "isu"),
  new RegExp(String.raw`^${EN_ASK}${EN_MAKE}\s+to\s+(?!(?:the|a|an|my|our|his|her|their|your|this|that|these|those|me|you|him|them|us|all|everyone|everybody|each)\b)(?<words>\S.+)$`, "isu"),
  new RegExp(String.raw`^${EN_ASK}(?:save|add|keep)\s+["“](?<words>[^"“”]+)["”]\s+as\s+a\s+note[.!]*$`, "isu"),
  new RegExp(String.raw`^(?:(?:이거|이것|이 내용|다음|다음 내용|아래 내용)(?:을|를)?\s*)?${KO_DO}(?:${KO_END})?${THEN}(?<words>.+)$`, "su"),
  // Without a sign between them, only what does not go on with another wish.
  new RegExp(String.raw`^${KO_DO}${KO_END}\s+(?!그리고|그러고|그런데|근데|그럼|고마워|감사)(?<words>.+(?<!(?:줘|줘요|주세요|줄래|줄래요|주십시오|\?|？)[.!~]*))$`, "su"),
  new RegExp(String.raw`^(?:["“'‘](?<quoted>[^"“”'‘’]+)["”'’]\s*(?:이?라고)?|(?<words>.+(?:다(?=고)|기(?=라고)))(?:고|라고))\s*${KO_DO}${KO_END}[.!~]*$`, "su"),
  new RegExp(String.raw`^(?:(?:これ|次|以下|次の内容|以下の内容)を\s*)?${JA_DO}${THEN}(?<words>.+)$`, "su"),
  // "もっと" and "ちゃんと" say how, and quote nothing.
  new RegExp(String.raw`^(?:「(?<quoted>[^「」]+)」|(?<words>[^「」]+?))(?:って|(?<![っんあ])と)\s*${JA_DO}[。.!！]*$`, "su"),
];
/** Words that only point at something else. What they mean stands in the conversation, and nobody can look there for it. */
const POINTS = /^(?:(?:this|that|it|these|those|them|(?:all |everything )?(?:of )?(?:the )?above|(?:the|your) last (?:answer|message)|what (?:we|you|i|he|she|they)\b.*)|(?:이거|이것|그거|그것|저거|저것|이 내용|그 내용|위 내용|위에|방금|아까)(?:\s.*)?(?:을|를|만)?|(?:これ|それ|あれ|上の|さっきの|今の).{0,12})[\s.。!]*$/isu;

export function noteAsked(message: string): string | undefined {
  const text = message.trim();
  if (text.length > MAX_NOTE) return undefined;
  for (const form of FORMS) {
    const { words, quoted } = form.exec(text)?.groups ?? {}, given = (quoted ?? words)?.trim();
    if (given) return POINTS.test(given) ? undefined : wordsFrom(message, given);
  }
  return undefined;
}
