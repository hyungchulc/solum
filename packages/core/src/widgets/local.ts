import type { WidgetPart, WidgetSpec } from "../types.js";
import { checkedWidget } from "./description.js";
import { readyWidget } from "./ready.js";

type LocalPlan = { widget: WidgetSpec } | { refused: "noData" };
const periods = [
  ["today", /\btoday(?:'s)?\b|오늘|今日/],
  ["this_week", /\bthis week(?:'s)?\b|이번\s*주|今週/],
  ["this_month", /\bthis month(?:'s)?\b|이번\s*달|今月/],
  ["last_7_days", /\b(?:past|last) (?:7|seven) days\b|최근\s*(?:7일|일주일)|過去7日間/],
  ["last_30_days", /\b(?:past|last) (?:30|thirty) days\b|최근\s*30일|過去30日間/],
] as const;
const groups = [
  ["model", /\b(?:by|per|for each) model\b|모델\s*별|モデル別/],
  ["day", /\b(?:(?:by|per) day|daily)\b|일별|날짜\s*별|日別/],
  ["total", /\btotal\b|전체|합계|合計/],
] as const;

/** Only complete, unambiguous card commands qualify. Quoted wishes, questions about cards, edits and extra constraints
 * must reach the usual planner. The composer and daemon use the same test, including when no AI is connected. */
export function localWidgetPlan(message: string): LocalPlan | undefined {
  if (message.length > 300) return;
  const text = message.trim().toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ").replace(/[.!?。！]$/, "");
  const ko = /[가-힣]/.test(text), ja = /[ぁ-んァ-ヶ]/.test(text);
  const name = (english: string, korean: string, japanese: string) => ko ? korean : ja ? japanese : english;
  let subject: string | undefined;
  if (ko || ja) {
    const words = text.replaceAll(" ", "");
    subject = /^(?:다음을보여주는위젯을만들어줘:|次を表示するウィジェットを作って[:：])(.+)$/.exec(words)?.[1]
      ?? /^(?:(?:내)?(?:대시보드|첫화면|홈)에|ダッシュボードに)?(.+?)(?:을보여주는|를보여주는|の)?(?:카드|위젯|カード|ウィジェット)(?:를|을|로|を|가|이)?(?:(?:만들어|추가해|보여|표시해|고정해)(?:줘|주세요|줘요)?|보고싶어(?:요)?|作って|表示して|追加して)$/.exec(words)?.[1]
      ?? /^(?:내)?(?:대시보드|첫화면|홈)에(?:서)?(.+?)(?:을|를|가|이)?(?:(?:보여|추가해|표시해)(?:줘|주세요|줘요)|보고싶어(?:요)?)$/.exec(words)?.[1];
  } else {
    const words = text.replace(/^(?:please |can you |could you )/, "").replace(/ please$/, "");
    const request = /^(?:show|add|put|pin|create|make|build|give|i want|i'd like)(?: me| to see)? (.+)$/.exec(words)?.[1];
    if (!request) return;
    const item = request.replace(/^(?:an?|my|the) /, "");
    const what = item.replace(/ (?:on|to) (?:my |the )?(?:dashboard|first screen|home)$/, "");
    const withoutCard = what.replace(/ (?:as (?:a )?)?(?:dashboard )?(?:card|widget)\b/, "");
    subject = /^(?:dashboard )?(?:card|widget) (?:with |for |showing |that shows |of )?(.+)$/.exec(what)?.[1]
      ?? (withoutCard !== item ? withoutCard : undefined);
  }
  if (!subject) return;
  subject = subject.replace(/^(?:my |the |내)/, "");
  const make = (title: string, part: WidgetPart): LocalPlan => ({ widget: checkedWidget({ version: 1, title, size: "medium", parts: [part] }) });
  if (/^(?:weather|news|stock prices|screen time|battery|날씨|뉴스|주가|스크린타임|天気|ニュース|株価)$/.test(subject)) return { refused: "noData" };
  if (/^(?:overdue tasks|late tasks|밀린할일|기한이지난할일|期限切れのタスク)$/.test(subject))
    return make(name("Overdue tasks", "기한이 지난 할 일", "期限切れのタスク"), { kind: "check_list", query: { types: ["task"], when: { by: "due", in: "overdue" }, sort: "due", limit: 8 } });
  if (/^(?:tasks due this week|this week's tasks|이번주할일|今週のタスク)$/.test(subject))
    return { widget: readyWidget("due_this_week", { title: name("Due this week", "이번 주 할 일", "今週のタスク") }) };
  if (/^(?:clock|시계|時計)$/.test(subject)) return make(name("Clock", "시계", "時計"), { kind: "clock" });

  const description = subject;
  const [period, span] = periods.find(([, match]) => match.test(description)) ?? ["last_7_days", undefined];
  const [groupBy, group] = groups.find(([, match]) => match.test(description)) ?? ["total", undefined];
  if (span) subject = subject.replace(span, "");
  if (group) subject = subject.replace(group, "");
  const source = subject.trim().replace(/\s+/g, " ").replace(/ (?:for|over)(?: the)?$/, "").replace(/^の|の$/g, "");
  if (!/^(?:(?:solum|model|ai|token) )?(?:usage|tokens|requests|requests and tokens|tokens and requests)$|^(?:solum|모델|토큰|ai)?(?:사용량|요청수|토큰수|usage)$|^(?:モデル|トークン)?使用量$/.test(source)) return;
  const title = groupBy === "model" ? name("Usage by model", "모델별 사용량", "モデル別使用量")
    : groupBy === "day" ? name("Daily usage", "일별 사용량", "日別使用量") : name("Usage", "사용량", "使用量");
  return make(title, { kind: "usage", period, groupBy });
}
