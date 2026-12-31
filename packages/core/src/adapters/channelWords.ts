import type { OneDb } from "../db/oneDb.js";
import { languageOfMessage, type Language } from "../languages.js";
import { computerLanguage, getSettings } from "../settings/settings.js";

/** What Solum itself writes into a connected chat, without a model. The app shows none of it, so it is not among its texts. No native speaker has read the ones after Japanese yet. */
const WORDS: Record<Language, { paused: string; left: (count: number) => string }> = {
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
  "zh-Hans": {
    paused: "我在这里先暂停一下，因为短时间内来回太频繁，我可能是在和另一个程序对话。请过一分钟左右再写给我，我会继续回答。",
    left: (count) => `之前的 ${count} 条消息没有回答。`,
  },
  "zh-Hant": {
    paused: "我在這裡先暫停一下，因為短時間內來回太頻繁，我可能是在和另一個程式對話。請過一分鐘左右再寫給我，我會繼續回答。",
    left: (count) => `之前的 ${count} 則訊息沒有回答。`,
  },
  es: {
    paused: "He hecho una pausa aquí, porque nos hemos escrito muchas veces en poco tiempo y puede que esté hablando con otro programa. Escríbeme de nuevo dentro de un minuto o más tarde, y sigo.",
    left: (count) => count === 1 ? "Aquí queda sin responder un mensaje anterior." : `Aquí quedan sin responder ${count} mensajes anteriores.`,
  },
  "pt-BR": {
    paused: "Fiz uma pausa aqui, porque trocamos muitas mensagens em pouco tempo e posso estar falando com outro programa. Escreva para mim de novo daqui a um minuto ou mais tarde, e eu continuo.",
    left: (count) => count === 1 ? "Uma mensagem anterior ficou sem resposta aqui." : `Aqui ficaram sem resposta ${count} mensagens anteriores.`,
  },
  fr: {
    paused: "Je me suis arrêté ici, car nous avons échangé très souvent en peu de temps et je parle peut-être avec un autre programme. Écris-moi de nouveau dans une minute ou plus tard, et je continue.",
    left: (count) => count === 1 ? "Un message précédent reste ici sans réponse." : `${count} messages précédents restent ici sans réponse.`,
  },
  de: {
    paused: "Ich habe hier angehalten, weil wir in kurzer Zeit sehr oft hin und her geschrieben haben und ich vielleicht mit einem anderen Programm rede. Schreib mir in einer Minute oder später wieder, dann mache ich weiter.",
    left: (count) => count === 1 ? "Eine Nachricht von vorher bleibt hier ohne Antwort." : `${count} Nachrichten von vorher bleiben hier ohne Antwort.`,
  },
  sv: {
    paused: "Jag har pausat här, eftersom vi skrev fram och tillbaka väldigt ofta på kort tid och jag kanske pratar med ett annat program. Skriv till mig igen om en minut eller senare, så fortsätter jag.",
    left: (count) => count === 1 ? "Ett tidigare meddelande blev här utan svar." : `${count} tidigare meddelanden blev här utan svar.`,
  },
};

export const PAUSED_SENTENCES = Object.values(WORDS).map(({ paused }) => paused);

/** In the language that the user chose for the app. While that follows the computer, the message decides first. */
export function channelWords(db: OneDb, message: string) {
  const chosen = getSettings(db).general.language;
  return WORDS[chosen === "system" ? languageOfMessage(message, computerLanguage()) : chosen];
}
