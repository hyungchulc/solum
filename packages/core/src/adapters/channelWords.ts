import type { OneDb } from "../db/oneDb.js";
import { getSettings } from "../settings/settings.js";

/** What Solum itself writes into a connected chat, without a model. The app shows none of it, so it is not among its texts. */
const WORDS = {
  en: {
    paused: "I have paused here, because we went back and forth very often in a short time and I may be talking with another program. Write to me again in a minute or later, and I go on.",
    left: (count: number) => count === 1 ? "One message from before is left out here." : `${count} messages from before are left out here.`,
  },
  ko: {
    paused: "짧은 시간에 너무 자주 주고받아서 잠시 멈췄어요. 다른 프로그램과 이야기하고 있을 수도 있어서요. 1분쯤 뒤에 다시 써 주시면 이어서 답할게요.",
    left: (count: number) => `그 전에 온 메시지 ${count}개에는 답하지 못했어요.`,
  },
  ja: {
    paused: "短い時間に何度もやり取りしたので、一時停止しました。別のプログラムと話しているのかもしれません。1 分ほどしてからもう一度書いてください。続きをお答えします。",
    left: (count: number) => `その前のメッセージ ${count} 件にはお答えできていません。`,
  },
} as const;

export const PAUSED_SENTENCES = Object.values(WORDS).map(({ paused }) => paused);

/** In the language that the user chose for the app. While that follows the computer, solumd does not know it, so the message decides. */
export function channelWords(db: OneDb, message: string) {
  const chosen = getSettings(db).general.language;
  if (Object.hasOwn(WORDS, chosen)) return WORDS[chosen as keyof typeof WORDS];
  return WORDS[/\p{Script=Hangul}/u.test(message) ? "ko" : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(message) ? "ja" : "en"];
}
