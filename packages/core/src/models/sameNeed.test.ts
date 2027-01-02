import { describe, expect, it } from "vitest";
import { lengthOf, needOf } from "./choice.js";
import { classifyTask, roleOf } from "./routing.js";

/** The same question in English, Korean and Japanese. The first four are the table of #739. */
const SAME: [en: string, ko: string, ja: string][] = [
  ["What did we decide about the supplier contract at yesterday's meeting, and who follows up?", "어제 회의에서 공급업체 계약은 어떻게 하기로 했고 누가 후속 처리해?", "昨日の会議で仕入先との契約はどう決まって、誰が対応する？"],
  ["Which of these two bikes should I buy if I want to ride to work all year, also in the rain?", "비 오는 날에도 일 년 내내 자전거로 출근하려면 이 둘 중에 어떤 걸 사는 게 나을까?", "雨の日も一年中自転車で通勤するなら、この二台のどちらを買うべき？"],
  ["The dishwasher has leaked since the repair last week. What can I check before I call again?", "지난주에 수리한 뒤로 식기세척기에서 물이 새. 다시 전화하기 전에 뭘 확인하면 돼?", "先週の修理のあとから食洗機が水漏れしてる。また電話する前に何を確認すればいい？"],
  ["Plan my week around the three deadlines and leave Wednesday afternoon free for me.", "마감 세 개에 맞춰서 이번 주 계획 짜 줘. 수요일 오후는 비워 두고.", "三つの締め切りに合わせて今週の計画を立てて。水曜の午後は空けておいて。"],
  // Quick ones.
  ["What time is my dentist appointment?", "치과 예약 몇 시야?", "歯医者の予約は何時？"],
  ["What is due today?", "오늘 마감인 게 뭐야?", "今日が締め切りのものは？"],
  ["Where did I put the warranty for the fridge?", "냉장고 보증서 어디에 뒀지?", "冷蔵庫の保証書はどこに置いた？"],
  ["How many vacation days do I have left?", "휴가 며칠 남았어?", "有給はあと何日残ってる？"],
  ["What is Mina's phone number?", "미나 전화번호 뭐야?", "ミナの電話番号は？"],
  ["Remind me to water the plants tonight.", "오늘 밤에 화분에 물 주라고 알려 줘.", "今夜植物に水をやるよう知らせて。"],
  ["Is the pharmacy open on Sunday?", "약국 일요일에 문 열어?", "薬局は日曜日に開いてる？"],
  // Everyday ones that take some thought.
  ["My sister is coming with two small children. What could we do with them if it rains the whole weekend?", "누나가 어린아이 둘을 데리고 와. 주말 내내 비가 오면 아이들이랑 뭘 하면 좋을까?", "姉が小さい子供を二人連れて来る。週末ずっと雨だったら、子供たちと何をしたらいいかな？"],
  ["The landlord wants to raise the rent by eight percent in March. What are my options, and what should I ask first?", "집주인이 3월에 월세를 8퍼센트 올리겠대. 내가 할 수 있는 게 뭐고, 먼저 뭘 물어봐야 해?", "大家さんが三月に家賃を八パーセント上げたいと言ってる。どんな選択肢があって、まず何を聞くべき？"],
  ["I keep waking up at four and cannot fall asleep again. What could I change in the evening?", "자꾸 새벽 네 시에 깨서 다시 잠이 안 와. 저녁에 뭘 바꿔 보면 좋을까?", "いつも朝四時に目が覚めて、もう眠れない。夜の過ごし方で何を変えたらいい？"],
  ["Which of my open tasks could I hand to somebody else before I go on holiday next Friday?", "다음 주 금요일에 휴가 가기 전에 열린 할 일 중에 다른 사람한테 넘길 수 있는 게 뭐야?", "来週の金曜に休暇に入る前に、残っているタスクのうち誰かに任せられるものはどれ？"],
  ["What should I cook tonight with leeks, eggs and half a cabbage if one of us eats no milk products?", "대파랑 달걀, 양배추 반 통으로 오늘 저녁에 뭘 만들까? 한 명은 유제품을 못 먹어.", "長ねぎと卵とキャベツ半分で今夜何を作ろうか？一人は乳製品を食べられない。"],
  ["How do I tell a good friend that I cannot come to her wedding without hurting her feelings?", "친한 친구한테 결혼식에 못 간다고 마음 상하지 않게 말하려면 어떻게 해야 할까?", "親しい友達に、傷つけずに結婚式に行けないと伝えるにはどうすればいい？"],
  // Named kinds of work.
  ["Compare the two phone plans.", "두 휴대폰 요금제를 비교해 줘.", "二つの携帯プランを比較して。"],
  ["What are the pros and cons of working from home on Fridays?", "금요일마다 재택근무하면 장단점이 뭐야?", "金曜日に在宅勤務する長所と短所は？"],
  ["What is the trade-off between the two heating offers?", "난방 견적 두 개의 트레이드오프가 뭐야?", "二つの暖房の見積もりのトレードオフは？"],
  ["Fix this bug in the parser.", "파서에 있는 이 버그 고쳐 줘.", "パーサーのこのバグを直して。"],
  ["Help me debug this.", "이거 디버깅 좀 도와줘.", "これのデバッグを手伝って。"],
  ["Refactor this so that it is easier to read.", "읽기 쉽게 리팩토링해 줘.", "読みやすくリファクタリングして。"],
  ["Why does this Python loop never end?", "이 파이썬 반복문은 왜 안 끝나?", "このパイソンのループはなぜ終わらない？"],
  ["Is this regex right?", "이 정규식 맞아?", "この正規表現は合ってる？"],
  ["Where is the barcode on this ticket?", "이 표에 바코드가 어디 있어?", "このチケットのバーコードはどこ？"],
  // With a wish for how it is answered.
  ["Briefly: what changed in the contract?", "계약에서 뭐가 바뀌었는지 간단하게 알려 줘.", "契約で何が変わったか、簡潔に教えて。"],
  ["Give me a short answer: do I need a visa for Taiwan?", "짧게 답해 줘. 대만 가는 데 비자가 필요해?", "短く答えて。台湾に行くのにビザは要る？"],
  ["Go through my tax papers step by step.", "세금 서류를 차근차근 같이 봐 줘.", "税金の書類をステップバイステップで見て。"],
  ["Think hard: what did I forget for the move?", "잘 생각해 봐. 이사 준비에서 내가 빠뜨린 게 뭐야?", "よく考えて。引っ越しで忘れていることは？"],
  ["Summarize the meeting with the school.", "학교랑 한 회의를 요약해 줘.", "学校との会議を要約して。"],
  ["Write a thank-you note to my neighbor.", "이웃한테 보낼 감사 편지를 써 주세요.", "隣の人へのお礼の手紙を書いてください。"],
  ["Rephrase this so that it sounds kinder.", "더 다정하게 들리게 고쳐 써 줘.", "もっと優しく聞こえるように言い換えて。"],
];
const judged = (message: string) => { const task = classifyTask(message), role = roleOf(message, task); return { role, ...needOf(message, role) }; };

describe("how hard a message is, in every language", () => {
  it.each(SAME)("%s", (en, ko, ja) => {
    expect({ ko: judged(ko), ja: judged(ja) }).toEqual({ ko: judged(en), ja: judged(en) });
  });
});

describe("the length of a message", () => {
  it("does not make one a quick lookup only because its language is short", () => {
    for (const message of SAME.slice(0, 4).flat()) expect(judged(message), message).toMatchObject({ role: "chat", tier: "standard", effort: "medium" });
    for (const message of SAME[4]!) expect(judged(message), message).toMatchObject({ role: "quick_lookup", tier: "light", effort: "low" });
  });

  it("is as before for every other script, and fair to Chinese too", () => {
    for (const text of ["", "What is due today?", "Où est mon rendez-vous ?", "Когда у меня встреча?", "👍 ok"]) expect(lengthOf(text)).toBe(text.length);
    expect([lengthOf("가나 다"), lengthOf("カレー"), lengthOf("今日は")]).toEqual([8.5, 7.5, 7.5]);
    expect(["昨天的会议上我们对供应商合同是怎么决定的，后续由谁来负责跟进？", "下雨天也想全年骑车上班的话，这两辆自行车我应该买哪一辆比较好？", "我的牙医预约是几点？"].map((message) => judged(message).tier)).toEqual(["standard", "standard", "light"]);
  });

  it("counts as long after as much text in every language", () => {
    const en = "Here is what they wrote to me about it. ".repeat(16), ko = "그 사람들이 그 일로 나한테 이렇게 써 보냈어. ".repeat(12), ja = "その件について先方からこう書いてきました。".repeat(12);
    expect([en, ko, ja].map((text) => classifyTask(text))).toEqual(["analysis", "analysis", "analysis"]);
    expect([ko, ja].every((text) => text.length < 600)).toBe(true);
  });

  it("takes no word of the content for a wish or a kind of work", () => {
    for (const message of ["바코드 어디 있어?", "애써 주셔서 고마워", "치아 교정 예약 몇 시야?", "その番組の名前が思い出せない"]) expect(judged(message), message).toMatchObject({ role: "quick_lookup", why: "task" });
  });

  it("takes briefly, 짧게 or 手短に inside what is asked about for no wish", () => {
    const about = [
      ["Why did he answer so briefly in the last mail? Is he angry about the delay, or just busy?", "왜 지난 메일에서 그가 그렇게 짧게 답했어? 지연 때문에 화난 걸까, 아니면 그냥 바쁜 걸까?", "前回のメールでなぜ彼はそんなに手短に答えたの？遅れたことに怒っているのか、ただ忙しいのか？"],
    ] as const;
    for (const [en, ko, ja] of about) {
      for (const message of [en, ko, ja]) expect(judged(message), message).toMatchObject({ role: "chat", tier: "standard", effort: "medium", why: "task" });
      expect({ ko: judged(ko), ja: judged(ja) }).toEqual({ ko: judged(en), ja: judged(en) });
    }
    for (const message of ["Why was his short answer wrong?", "Could you tell me why he answered so briefly in the last mail?", "그가 그렇게 짧게 답했는지 궁금해", "なぜ彼はそんなに手短に答えたの？"]) expect(judged(message), message).toMatchObject({ why: "task" });
    // A word about somebody else's care is no wish for care either.
    expect(judged("Why did she explain it so carefully?")).toEqual(judged("Why did she explain it?"));
    expect(judged("Can you tell me why she explained it so carefully?")).toEqual(judged("Can you tell me why she explained it?"));
  });

  it("counts the same word as a wish when it asks how the answer is given", () => {
    for (const message of [
      "Briefly, why did he answer so briefly in the last mail?",
      "짧게 답해 줘. 어제 회의에서 공급업체 계약은 어떻게 하기로 했어?",
      "手短に教えて。昨日の会議で何を決めた？",
    ]) expect(judged(message), message).toMatchObject({ tier: "light", effort: "low", why: "quick" });
    expect(judged("Could you answer briefly: what changed in the contract?")).toMatchObject({ tier: "light", effort: "low", why: "quick" });
    expect(judged("Could you briefly explain what changed in the contract?")).toMatchObject({ tier: "light", effort: "low", why: "quick" });
    expect(judged("Can you answer briefly: why did he answer so briefly?")).toMatchObject({ tier: "light", effort: "low", why: "quick" });
  });

  it("takes a quoted wish for what somebody said, not for what the assistant is asked to do", () => {
    for (const message of [
      'He said "please answer briefly" in the mail. What should I reply?',
      '그가 메일에 "짧게 답해 줘"라고 썼어. 뭐라고 답하지?',
      "彼がメールに「手短に答えて」と書いてきた。何と返そう？",
    ]) expect(judged(message), message).toMatchObject({ why: "task", tier: "standard" });
  });
});
