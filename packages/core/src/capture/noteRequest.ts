// Whether a message in the chat asks to write something down, and what. No model is needed for it, and none can cause it.
// The desktop app imports this file too, so nothing here may need Node at run time.

const S = "[\\s\\S]";
/** Said to the app by name first. */
const NAME = "(?:(?:hey\\s+)?(?:solum|솔룸)(?:아|야)?[,，!\\s]+)?";

// Korean. With "줘" or "둬" it is a request. "메모해" alone can go on as "메모해 둔 거", so it needs a colon or a new line.
const KO = "(?:메모|노트)(?:를|로|에|장에)?\\s*(?:좀\\s*)?(?:해|남겨|적어|써|저장해|기록해|추가해)";
const KO_ASKS = `${KO}\\s*(?:줘요?|주세요|주라|주렴|줄래요?|놔(?:\\s*(?:줘요?|주세요))?|둬(?:요|줘)?|두세요)`;
const KO_THIS = "(?:(?:이거|이것|이걸|이\\s*내용|다음(?:\\s*내용)?(?:을|은)?)\\s*(?:좀\\s*)?)?";

// Japanese. "メモして" is a request already.
const JA = "(?:メモ|ノート)(?:に|を|として|へ)?\\s*(?:して|取って|とって|残して|書いて|保存して|追加して)(?:おいて)?(?:ください|下さい|くれる|くれますか|もらえる|もらえますか|ほしい|欲しい)?[ねよ]?";
const JA_THIS = "(?:(?:これ|次の内容|以下)(?:を|も)?\\s*)?";

const EN_PLEASE = "(?:please\\s+|(?:can|could|would)\\s+you\\s+(?:please\\s+)?)?";
const EN = `${EN_PLEASE}(?:make|take|add|write|save|leave|create)\\s+(?:me\\s+)?(?:a\\s+|this\\s+(?:as|in)\\s+a\\s+)?(?:quick\\s+)?(?:note|memo)`;

const END = "\\s*[.!~。！？?…]*\\s*$";
const at = (pattern: string) => new RegExp(`^${NAME}${pattern}`, "iu");

/** What comes after a colon or on the next lines is meant word for word. */
const EXACT = [
  at(`${KO_THIS}(?:${KO_ASKS}|${KO}|메모|노트)\\s*(?:[:：]|[.!~]?\\s*\\n)\\s*(${S}+)$`),
  at(`${JA_THIS}(?:${JA}|メモ|ノート)\\s*(?:[:：]|[。！]?\\s*\\n)\\s*(${S}+)$`),
  at(`(?:${EN}|${EN_PLEASE}(?:note|write)\\s+(?:this\\s+)?down|note(?:\\s+to\\s+self)?|memo)\\s*(?:[:：]|[.!]?\\s*\\n)\\s*(${S}+)$`),
  at(`(${S}+?)(?:이라고|라고)\\s*${KO_ASKS}${END}`),
  at(`["“「『](${S}+?)["”」』](?:と|って|を)?\\s*${JA}${END}`),
];
const LOOSE = [
  at(`${KO_THIS}${KO_ASKS}(?:[,，.!~\\-–—]\\s*|\\s+)(${S}+)$`),
  at(`(${S}+?다)고\\s*${KO_ASKS}${END}`),
  at(`(${S}+?)[\\s,，.:：]+(?:좀\\s*)?${KO_ASKS}${END}`),
  at(`${JA_THIS}${JA}(?:[、,。！!]\\s*|\\s+)(${S}+)$`),
  at(`(${S}+?)(?:[\\s、。,]|と|って|を)+${JA}${END}`),
  at(`${EN}(?:\\s*[,\\-–—]\\s*|\\s+(?:that|saying)\\s+)(${S}+)$`),
  // "Write a note to Anna" is a letter, so only these two verbs.
  at(`${EN_PLEASE}(?:make|take)\\s+(?:a\\s+)?(?:quick\\s+)?(?:note|memo)\\s+to\\s+(?!(?:me|my|the|an?|this|that|self|him|her|them|us|our|your)\\b)(${S}+)$`),
  at(`${EN_PLEASE}note\\s+(?:down\\s+)?that\\s+(${S}+)$`),
  at(`(${S}+?)[,.;:\\-–—\\n]\\s*(?:please\\s+)?(?:(?:note|write|jot)\\s+(?:this|that|it)\\s+down|(?:save|keep)\\s+(?:this|that|it)\\s+as\\s+a\\s+(?:note|memo)|make\\s+a\\s+note(?:\\s+of\\s+(?:this|that|it))?)(?:\\s+please)?${END}`),
];

/**
 * What only somebody who has read the chat or the workspace could write down: "what we decided", "a summary of it", "look it up and note it".
 * That is for the assistant to answer, and nothing is saved.
 */
const NEEDS_MORE = [
  /[?？]/u,
  /^(?:이거|이것|이걸|그거|그것|그걸|저거|이|그|이\s*대화|좀|나중에|오늘|지금)(?:\s*좀)?$/u,
  /^(?:위|위에|방금|아까|여기)(?:\s|$)/u,
  /(?:거|것|걸|내용|요약|정리|결과|답변|대화|얘기|이야기)(?:을|를|은|는|도|만)?(?:\s*좀)?$/u,
  /(?:해서|하고|아서|어서|여서|찾아서|한\s*(?:다음|뒤|후)에?)$/u,
  /^(?:これ|それ|あれ|この(?:内容|会話)|今日|今)$/u, /^(?:上の|さっきの|先ほどの|今の)/u,
  /(?:こと|内容|結果|要約|まとめ|話|もの|やつ|会話)$/u, /(?:[いしきちにびみりえけせてねべめれっん]て|んで|して)$/u,
  /^(?:this|that|it|these|those|everything|the (?:above|answer|summary|result))$/iu,
  /^(?:what|how|why|when|where|who|which)\s+(?:we|i|you|they|he|she|it|was|were|is|are)\b/iu,
  /^(?:find|look up|search|summari[sz]e|check|list|compare)\b.*\band\b/iu,
];

/** A pair of quotes around the whole text only says where it begins and ends. */
const bare = (text: string) => /^(["“'‘「『])([\s\S]+)(["”'’」』])$/u.exec(text)?.[2]?.trim() ?? text;

/** The text to save as a note, in the user's own words. Undefined when the message asks for something else, or not clearly. */
export function noteRequest(message: string): string | undefined {
  const text = message.trim();
  for (const [forms, loose] of [[EXACT, false], [LOOSE, true]] as const) for (const form of forms) {
    const found = form.exec(text)?.[1]?.trim();
    if (!found || !/[\p{L}\p{N}]/u.test(found)) continue;
    if (loose && NEEDS_MORE.some((sign) => sign.test(found.replace(/[\s,.、。]+$/u, "")))) return undefined;
    return bare(found);
  }
  return undefined;
}
