/**
 * Names of people, street addresses and dates of birth, found by rules in English, Korean and Japanese. There is no model and no list of
 * all names here, so each rule needs a sign around the name that says that it is somebody whom the user knows: a title, a greeting, a
 * relation, a signature, an address next to it. "Who was Marie Curie?" has none, and must stay as it is, or nobody could answer it.
 * What is not sure is left alone, because a word that is taken out by mistake makes the answer worse.
 */

export type PersonalKind = "person" | "place" | "birth";
export interface PersonalSpan { start: number; end: number; kind: PersonalKind }

const words = (text: string) => text.trim().split(/\s+/);
const any = (text: string) => `(?:${words(text).sort((a, b) => b.length - a.length).join("|")})`;

// English and other Latin letters.
const CAP = "\\p{Lu}[\\p{Ll}'’]+(?:-\\p{Lu}\\p{Ll}+)?";
/** Given names that are hardly ever another word. "Will", "Mark", "Grace" or "Jordan" would be. */
const GIVEN = new Set(words(`Aaron Abigail Adam Adrian Aisha Alan Albert Alejandro Alex Alexander Alexandra Alexis Alice Alicia Alison Allison Amanda Amelia Amir Amy Ana Andrea Andrew Andy
  Angela Anita Anna Anne Anthony Antonio Arthur Ashley Barbara Ben Benjamin Bernard Beth Betty Bob Bradley Brandon Brenda Brian Brittany Bruce Bryan Caleb Cameron Carl Carla Carlos Carol
  Caroline Catherine Cathy Charles Charlie Chloe Chris Christian Christina Christine Christopher Cindy Claire Claudia Connor Craig Cynthia Daniel Daniela Danielle Dave David Deborah Dennis Derek Diana
  Diane Diego Dmitri Donald Donna Doris Dorothy Doug Douglas Dylan Edward Eileen Elaine Elena Elizabeth Ella Ellen Emily Emma Eric Erica Erik Erin Ethan Eugene Evelyn Fatima
  Felix Fiona Fernando Francesca Francisco Gabriel Gary George Gerald Gloria Greg Gregory Hannah Harold Heather Hector Helen Henry Howard Ian Igor Ingrid Irene Isaac Isabel Isabella
  Ivan Jack Jacob Jake James Jamie Jane Janet Jason Javier Jeff Jeffrey Jennifer Jenny Jeremy Jerry Jessica Jill Jim Jimmy Joan Joanna Joe Joel John Johnny Jonathan Jorge
  Jose José Joseph Josh Joshua Juan Judith Judy Julia Julian Julie Justin Karen Karl Kate Katherine Kathleen Kathy Katie Keith Kelly Kenneth Kevin Kim Kimberly Kristen Kyle
  Larry Laura Lauren Lawrence Leah Leo Leonard Leslie Liam Linda Lisa Logan Louis Louise Lucas Lucy Luis Luke Maggie Marcus Margaret Maria María Marie Mario Martha Martin
  Marvin Mary Matt Matthew Maya Megan Melanie Melissa Mia Michael Michelle Miguel Mike Mohamed Mohammed Monica Muhammad Nancy Naomi Natalie Natasha Nathan Nicholas Nicole Nina Noah Nora
  Oliver Olivia Omar Oscar Pablo Pamela Patricia Patrick Paul Paula Pedro Peter Philip Phillip Priya Rachel Rafael Rahul Raj Ralph Raymond Rebecca Ricardo Richard Robert Roberto Roger Ronald
  Rosa Ruth Ryan Samantha Samuel Sandra Sara Sarah Scott Sean Sebastian Sergei Sharon Shirley Simon Sofia Sophia Sophie Stephanie Stephen Steve Steven Stuart Susan Suzanne Sylvia
  Tamara Tanya Ted Teresa Terry Theresa Thomas Tim Timothy Tina Todd Tom Tony Tracy Tyler Valerie Vanessa Victor Vincent Vivian Walter Wendy William Yolanda Yusuf Zachary Zoe
  Ahmed Ali Anastasia Anil Arjun Astrid Björn Camille Chloé Deepak Giulia Hans Hassan Hiroshi Ivana Jürgen Karin Katarina Kenji Klaus Lars Layla Luca Lukas Marta Matteo Mei Nadia Nikolai Olga Pierre Ravi Sanjay Sofía Sunita Sven Svetlana Vladimir Wei Yuki Zeynep`));
/** Never a name behind a title, a greeting or a relation, and never the surname behind a given name. */
const NOT_A_NAME = new Set(words(`Mr Mrs Ms Mx Dr Prof Professor Sir Madam Team All Everyone Everybody Hiring Customer Customers Editor Mom Dad Mum There Google Siri Alexa Claude ChatGPT Santa God Diary World Friend Friends Colleague Colleagues Support Service
  Project Product Untitled Document File Folder Page Test Example Pepper Seuss Strange Strangelove Who Bean Robot President Speaker Chairman Martens Dre Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December
  Street Avenue Road Lane Boulevard University College Hospital Airport City County Park School Bank Inc Corp Ltd Company Foundation Institute Center Centre Day Island Beach Church Hotel Museum Prize Award
  Today Tomorrow Yesterday Tonight The This That These Those And But Or If When What Where Why How Is Are Was Were Has Have Had Will Would Should Could Can May Might Please Thanks Thank Sent Best Kind Regards Sincerely
  He She It They We You My Your His Her Their Our In On At For From To With About Also Then So Not No Yes Department Office Manager Director`));
const PERSON = `${CAP}(?: \\p{Lu}\\.)?(?: ${CAP}){0,2}`;
const RELATION = any(`friend colleague coworker co-worker boss manager supervisor wife husband spouse partner son daughter brother sister mother father mom dad neighbor neighbour landlord doctor dentist therapist lawyer teacher
  cousin uncle aunt niece nephew roommate flatmate client patient assistant girlfriend boyfriend fiancé fiancée fiance fiancee nanny tutor accountant grandmother grandfather grandma grandpa stepfather stepmother`);
/** What stands before a name, and whether its first word has to be one of the given names, because the sign is not enough: always, or when it is one word alone. */
const LATIN_SIGNS: [before: string, given: boolean | "alone", after?: string][] = [
  ["(?<![\\p{L}])(?:Mr|Mrs|Ms|Mx|Dr|Prof)\\.? ", false], ["(?<![\\p{L}])Professor ", false],
  ["(?<![\\p{L}])[Mm]y (?:full |legal )?name(?: is|'s|’s) ", false], ["(?<![\\p{L}])(?:I'm|I’m|I am|[Tt]his is|[Cc]all me) ", true, "(?=[.,!?;)\\n]|$| from | and | with | here| at )"],
  ["(?:^|\")[ \\t>]{0,4}Dear ", false, "(?=[ \\t]{0,4}[,:!\\n]|\"|$)"], ["(?:^|\")[ \\t>]{0,4}(?:Hi|Hello|Hey) ", true, "(?=[ \\t]{0,4}[,:!\\n–-]|\"|$)"],
  // One word alone can be a company.
  ["(?:[Rr]egards|[Ss]incerely|[Cc]heers|[Tt]hanks|[Bb]est(?: wishes)?|[Yy]ours(?: truly)?|[Ll]ove)[,.!]?[ \\t]{0,4}\\n\\s{0,4}", "alone", "(?=[ \\t]{0,4}(?:\\n|\"|$))"],
  [`(?<![\\p{L}])(?:[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Tt]heir) (?:\\p{Ll}+ )?${RELATION} `, "alone"],
  [`(?<![\\p{L}])(?:[Mm]y|[Oo]ur|[Hh]is|[Hh]er|[Tt]heir|[Tt]he) (?:\\p{Ll}+ )?${RELATION}(?:,| named| called) `, false],
  ["(?<![\\p{L}])(?:[Mm]et|[Mm]eet|[Mm]eeting|[Cc]all(?:ed)?|[Ee]mail(?:ed)?|[Tt]ext(?:ed)?|[Ll]unch|[Dd]inner|[Cc]offee|[Aa]ppointment|[Ii]nterview|[Tt]alk(?:ed)?|[Ss]poke|[Ss]peak|[Cc]atch up|1:1|[Rr]eply|[Rr]emind) (?:with |to )?", true],
  ["(?<![\\p{L}])(?:[Ff]ull [Nn]ame|[Nn]ame|[Pp]atient|[Pp]assenger|[Gg]uest|[Rr]ecipient|[Tt]enant)[ \\t]{0,4}:[ \\t]{0,4}", false, "(?=[ \\t]{0,4}(?:[,;(<|]|\\n|\"|$))"],
  ["(?<![\\p{L}])(?:Contact|Attendees?|Participants?|Assignee|Owner|From|To|Cc|CC)[ \\t]{0,4}:[ \\t]{0,4}", true],
];
/** What somebody did to the user, who can only mean a person of their own then. */
const DID = "(?=(?: has| had| just)? (?:wrote|said|told|asked|called|emailed|texted|sent|replied|owes|owed|invited|promised|paid|gave)(?: to)? (?:me|us|my|our)(?![\\p{L}]))";
const BELONGS = any("birthday phone number mobile address email e-mail house apartment flat appointment salary diagnosis surgery passport wedding funeral");
const LATIN = LATIN_SIGNS.map(([before, given, after = "(?![\\p{L}])"]) => ({ given, pattern: new RegExp(`(?=\\p{Lu})(?<=${before})${PERSON}${after}`, "gmu") }));
const LATIN_OWNER = new RegExp(`(?<![\\p{L}])${CAP}(?: ${CAP})?(?=['’]s (?:\\p{Ll}+ )?${BELONGS}(?![\\p{L}]))`, "gu");
const LATIN_DID = new RegExp(`(?<![\\p{L}])${CAP}(?: ${CAP})?${DID}`, "gu");
/** A name right before its address or number. */
const LATIN_NEAR = new RegExp(`(?<![\\p{L}])${CAP}(?: \\p{Lu}\\.)? ${CAP}(?=[ \\t]{0,4}[<(,:;|–-]{0,2}[ \\t]{0,4}(?:([A-Za-z0-9._%+-]{1,64})@|\\+?\\(?\\d{2,4}[)\\d \\t.-]{5,}))`, "gu");

/** Cuts the words off that cannot belong to a name. Nothing is left when it is none. */
function latinName(found: string, given: boolean | "alone"): string | undefined {
  const parts = found.split(" "), end = parts.findIndex((part) => NOT_A_NAME.has(part.replace(/['’]s$/, "")));
  const kept = end < 0 ? parts : parts.slice(0, end);
  while (/^\p{Lu}\.$/u.test(kept.at(-1) ?? "")) kept.pop();
  const own = kept.join(" ").replace(/['’]s?$/, "");
  return own && (!given || given === "alone" && kept.length > 1 || GIVEN.has(kept[0]!.replace(/['’]s?$/, ""))) ? own : undefined;
}

// Korean.
const KO_FAMILY = any("김 이 박 최 정 강 조 윤 장 임 한 오 서 신 권 황 안 송 전 홍 유 고 문 양 손 배 백 허 남 심 노 하 곽 성 차 주 우 구 민 류 나 진 지 엄 채 원 천 방 공 현 함 변 염 여 추 도 소 석 선 설 마 길 연 위 표 명 기 반 왕 금 옥 육 인 맹 제 모 탁 국 어 은 편 용");
/** Two syllables of which given names are made. Most other words have one that is not here. */
const KO_SYLLABLE = "[가강건겸경곤관광교구국권규균근금기길나남다단담대덕도동두라란람래령린림마만명모문미민배백범별병보본봉빈빛산상새서석선설섭성세소솔송수숙순슬승시식신아안애양여연열엽영예옥온완용우욱운웅원월유윤율은을의이익인일자장재정제조종주준중지진찬창채천철초춘충태택평표필하학한해향헌혁현형혜호홍화환효후훈휘흠흥희]";
/** Common words that look like a name of three syllables. */
const KO_WORDS = new Set(words(`강아지 고양이 이유식 배우자 이용자 고용주 이재민 주인공 신입생 전문가 정수기 전기차 자전거 이산화 주말에 하나도 조심해 이상해 주의해 정리해 한국인 외국인 진행자 지원자 지도자 구독자 구매자 소비자 제조사 안내원 기관장
  대학원 대학생 고등학 초등학 유치원 어린이 이해해 이모부 고모부 여동생 남동생 선생님 사장님 부장님 도우미 이용해 소개해 정신과 성형외 신경과 한의원 기자단 이사회 인사해 주인이 나라의 도시의 지역의 고대의 현대의 현재의 이번의 우선은 하지만 그리고
  고민해 소중한 유명한 중요한 이상한 정상인 일반인 유명인 노숙인 장애인 성소수 소수자 남성이 여성이 인도인 지구인 원주민 이주민 시민의 국민의 정치인 이웃인 조상은 장인은 도서관 방송인 연예인 여행자 하청업 전공의 전임의 주치의 이민자 유학생 전학생
  고3아이 하숙생 수강생 연구원 연구자 공무원 회사원 설계자 고인의 이성의 이유는 이유도 이유가 방문자 신청자 진상을 이재명 문재인 이순신 장영실 정약용 김대중 노무현 박근혜 이승만 박정희 윤석열 안중근 유관순
  전문의 주치의 공동체 기본기 선구자 신기한 주도자 안전한 이동은 성인이 소유자 제공자 신용도 전공자 조력자 지배자 공급자 참여자 유권자 주재원 기관사 조종사 정비사 우승자 진학은 이용은 이자는 이자가 이민은 이민이 전기는 전기가 기자가 기자는 기자에 기자도 하나는 하나가 하나로 우리도 우리는`));
const KO_NAME = `(?:${KO_FAMILY}${KO_SYLLABLE}{2}|(?:남궁|황보|제갈|선우|독고|사공)${KO_SYLLABLE}{1,2})`;
const KO_JOB = any("과장 대리 팀장 부장 차장 실장 사원 주임 대표 교수 선생 원장 간호사 변호사 세무사 회계사 매니저 기사 사장 이사 소장 상무 전무 담당자 담임 코치 약사 의사 조교 반장 선배 후배");
const KO_RELATION = any("친구 동료 상사 남편 아내 와이프 아들 딸 형 누나 언니 오빠 동생 사촌 조카 선배 후배 담당자 룸메이트 여자친구 남자친구 여친 남친 집주인 고객 환자 이웃 며느리 사위 장남 장녀 막내 팀원 동기");
const KO_END = "(?=(?:이가|이는|이를|이랑|이와|이의|이도|이한테|이에게|이|가|은|는|을|를|와|과|랑|하고|의|에게|한테|께|께서|도|만|야|아)?(?:[^가-힣]|$))";
const KOREAN = [
  `(?<![가-힣])${KO_NAME}(?=[ \\t]?(?:씨|님)(?![가-힣]*(?:앗|방울))|[ \\t]?${KO_JOB}님|[ \\t]${KO_JOB}(?:이|가|은|는|을|를|와|과|랑|하고|의|에게|한테|께|도|만)?(?:[^가-힣]|$))`,
  `(?<![가-힣])${KO_FAMILY}${KO_SYLLABLE}(?= 씨(?:[^가-힣]|[이가은는를와의께도]|에게|한테|하고|랑))`,
  `(?<![가-힣])${KO_NAME}(?=(?:이)?(?:한테|에게|께서|께)(?:서|는|도|만)?(?:[^가-힣]|$))`,
  `(?<![가-힣])${KO_NAME}(?=(?:이)?(?:랑|하고|와|과)[ ](?:싸|만나|만났|통화|얘기|이야기|대화|같이|함께|밥|점심|저녁|약속|헤어|결혼|연락))`,
  `(?<![가-힣])${KO_NAME}(?=(?:의)?[ ](?:결혼식|생일|장례식|돌잔치|병문안|연락처|전화번호|집[ ]?주소)(?:[^가-힣]|$|[이은을의에]))`,
  `(?<=(?:이름|성함|성명|예금주|수령인|받는[ ]?(?:사람|분)|보내는[ ]?(?:사람|분)|환자명)(?:은|는|이|가)?[ \\t]{0,4}[:：]?[ \\t]{0,4})${KO_NAME}(?=[^가-힣]|$|입니다|이에요|예요|이야|야|이고|이라|라고|이며|인데)`,
  `(?<=(?:^|[^가-힣])(?:저는|나는|제가|전|난)[ ])${KO_NAME}(?=입니다|이에요|예요|이야|야|이라고|라고|이고)`,
  `(?<![가-힣])${KO_NAME}(?=(?:이)?라는[ ](?:사람|분|친구|애|직원|학생|동료|고객|환자))`,
  `(?<=(?:^|[^가-힣])(?:(?:우리|제|내|저희)[ ])?${KO_RELATION}(?:인|의[ ]이름은)?[ ])${KO_NAME}${KO_END}`,
].map((pattern) => new RegExp(pattern, "gmu"));

// Japanese.
const HAN = "[\\u4e00-\\u9fff々]";
const JA_FAMILY = any(`佐藤 鈴木 高橋 田中 伊藤 渡辺 渡邊 渡部 山本 中村 小林 加藤 吉田 山田 佐々木 山口 松本 井上 木村 斎藤 斉藤 清水 山崎 阿部 池田 橋本 山下 石川 中島 前田 藤田 後藤 小川 岡田 村上 長谷川 近藤 石井 坂本 遠藤 青木 藤井 西村 福田 太田 三浦 藤原 岡本 松田 中川 中野 原田 小野
  田村 竹内 金子 和田 中山 石田 上田 森田 酒井 横山 柴田 宮崎 宮本 内田 高木 安藤 谷口 大野 丸山 今井 高田 河野 藤本 武田 村田 上野 杉山 増田 平野 大塚 千葉 久保 松井 小島 岩崎 桜井 野口 松尾 菊地 菊池 野村 新井 佐野 杉本 古川 島田 水野 川口 小山 北村 服部 福島 川上 永井 吉川 関口 本田 西田
  久保田 五十嵐 矢野 樋口 浅野 片山 大西 川崎 荒木 飯田`);
/** One letter, which begins many other words. So nothing may stand between it and what says that it is a name. */
const JA_SHORT = "[林森原辻堀関岡谷東]";
/** Given names behind which nobody has to look for another sign. */
const JA_GIVEN = any(`太郎 次郎 一郎 三郎 花子 健太 健一 健二 翔太 大輔 大輝 拓也 拓海 直樹 直人 和也 和彦 浩一 浩二 達也 哲也 裕太 裕介 祐介 雄太 雄一 隆 誠 智也 亮太 亮 翼 蓮 陽翔 悠斗 大翔 陽太 美咲 美香 美穂 美紀 由美 由美子 恵子 恵美 陽子 洋子 京子 裕子 優子 幸子 和子 久美子 明美 真由美
  智子 直美 直子 愛 彩 彩香 麻衣 舞 結衣 陽菜 葵 凛 さくら ひなた 七海 遥 千尋 真理子 香織 絵里 沙織 早紀 奈々 由紀 由紀子 純子 典子 翔 学 剛 豊 勇気 勇太 修 茂 進 清 正 実`);
/** What people are called by, but is what they do and not who they are. */
const JA_WORK = "(?<!サンタ|スタッフ|ユーザー|[タナヤザバカダ]ー|ニア|スト|マン|コンビニ)";
const JA_CALLED = "(?:さん|様|さま|くん|君|ちゃん|先生|先輩|部長|課長|係長|主任|店長|社長|教授)(?!(?!宛)[\\u4e00-\\u9fff])";
/** What stands behind a place or a company of the same name. */
const JA_NOT_GIVEN = "(?!県|市|区|町|村|技|駅|線|川|山|島|大|高校|銀行|商店|電|工|建|製|会|病院|店|家|組|社|支|本|城|通|橋|港)";
const JAPANESE = [
  `${JA_FAMILY}(?:[ \\u3000]?${JA_NOT_GIVEN}(?:${HAN}{1,3}?|[ぁ-ん]{2,4}?|[ァ-ヶー]{2,5}?))?(?=${JA_CALLED})`,
  `(?<![ァ-ヶー])[ァ-ヶー]{3,10}(?:・[ァ-ヶー]{2,10})?${JA_WORK}(?=${JA_CALLED})`,
  `(?<!${HAN})${JA_SHORT}(?:[ \\u3000]?${JA_GIVEN})?(?=${JA_CALLED})`, `(?<!${HAN})(?:${JA_FAMILY}|${JA_SHORT})(?:[ \\u3000]?${JA_GIVEN})(?!${HAN})`,
  `(?<=(?:氏名|名前|お名前|宛名|受取人|患者名)(?:は|[ \\u3000]{0,4}[:：])[ \\u3000]{0,4})${HAN}{2,4}[ \\u3000]?(?:${HAN}{1,3}|(?:(?!です)[ぁ-ん]){2,4}|[ァ-ヶー]{2,5})?(?=です|と申|と言|といい|で、|[。、,\\s(（\"]|$)`,
  `(?:${JA_FAMILY}(?:[ \\u3000]?(?:${HAN}{1,3}|[ぁ-ん]{2,4}))?|(?<=^|[のはがで、。\\s])${HAN}{2,5})(?=と申します|といいます(?:[。！]|$))`,
  `(?<=(?:友人|友達|同僚|上司|部下|先輩|後輩|妻|夫|彼氏|彼女|息子|娘|兄|弟|姉|妹|担当|担当者|隣人|取引先|大家)の)(?:${JA_FAMILY}(?:[ \\u3000]?${JA_GIVEN})?|${JA_GIVEN})(?=[はがをにとへも、。\\s]|から|まで|$)`,
].map((pattern) => new RegExp(pattern, "gmu"));

// Dates of birth, only where the text says that it is one.
const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const DATE = `(?:(?:19|20)\\d{2}[ ]?[-./年년][ ]?\\d{1,2}[ ]?[-./月월][ ]?\\d{1,2}(?:[ ]?[日일])?|\\d{2}년[ ]?\\d{1,2}월[ ]?\\d{1,2}일|(?:昭和|平成|令和|大正)[ ]?(?:\\d{1,2}|元)年\\d{1,2}月\\d{1,2}日|\\d{1,2}[ ]?[월月][ ]?\\d{1,2}[일日]|\\d{1,2}[-./]\\d{1,2}[-./](?:19|20)?\\d{2}|${MONTH} \\d{1,2}(?:st|nd|rd|th)?(?:,? (?:19|20)\\d{2})?|\\d{1,2}(?:st|nd|rd|th)?(?: of)? ${MONTH}(?:,? (?:19|20)\\d{2})?|(?:19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01]))(?!\\d)`;
const BIRTH = [
  `(?<=(?<![\\p{L}])(?:[Dd]ate of [Bb]irth|[Bb]irth ?[Dd]ate|DOB|D\\.O\\.B\\.?|dob|[Bb]irthday)(?: is| was|['’]s)?(?: on)?[ \\t]{0,4}[:：]?[ \\t]{0,4})${DATE}`,
  `(?<=(?<![\\p{L}])(?:I was|I'm|I am|I’m|[Mm]y \\p{Ll}+ was) born (?:on |in )?)${DATE}`,
  `(?<=(?:생년월일|생일|생신|출생일|태어난[ ]?날)(?:은|는|이|가)?[ \\t]{0,4}[:：]?[ \\t]{0,4}(?:음력[ ])?)${DATE}`, `(?<!\\d)${DATE}(?=생(?:[^가-힣]|$|이|인|입|으|인데))`, `(?<=(?:^|[^가-힣])(?:저는|나는|제가|내가|전|난)[ ])${DATE}(?=에[ ]?태어)`,
  `(?<=(?:生年月日|誕生日|生まれた日)(?:は|が)?[ \\u3000]{0,4}[:：]?[ \\u3000]{0,4})${DATE}`, `(?<!\\d)${DATE}(?=[ ]?(?:生まれ|生(?:[^\\u4e00-\\u9fff]|$)))`,
].map((pattern) => new RegExp(pattern, "gmu"));

// Addresses down to the house.
const STREET = "(?:Street|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|St)";
/** They are ordinary words too, so a place has to follow, or what says that it is an address has to come before. */
const STREET_TOO = "(?:Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Parkway|Pkwy|Square|Sq|Crescent|Close|Highway|Hwy|Trail|Circle|Ln)";
const FLAT = "(?:Apt|Apartment|Suite|Ste|Unit|Flat|#)\\.? ?#?[A-Za-z0-9-]{1,6}", CITY = "\\p{Lu}\\p{Ll}+(?: \\p{Lu}\\p{Ll}+){0,2}", CODE = "(?:[A-Z]{2} \\d{5}(?:-\\d{4})?|[A-Z]{1,2}\\d[A-Z\\d]? \\d[ABD-HJLNP-UW-Z]{2})";
const HOUSE = `(?:${FLAT}, )?(?<![\\p{L}\\d.,$€£-])\\d{1,5}[A-Za-z]?(?: [NSEW]\\.?)?(?: (?:\\p{Lu}[\\p{Ll}'’]+|\\d{1,3}(?:st|nd|rd|th))){1,3} `, AFTER = `(?:,? ${FLAT})?(?:, ${CITY})?(?:,? ${CODE})?(?![\\p{L}\\d])`;
const KO_AREA = "[가-힣]{1,6}(?:특별자치시|특별자치도|특별시|광역시|시|도|군|구|읍|면)";
const KO_FLAT = "(?:,?[ ]?(?:[가-힣A-Za-z0-9]{1,12}(?:아파트|빌라|빌딩|오피스텔|타워|맨션))?[ ]?(?:\\d{1,4}동)?[ ]?(?:(?:지하[ ]?|B)?\\d{1,3}층)?[ ]?(?:\\d{1,5}호)?)";
const PLACE = [
  `${HOUSE}${STREET}(?![\\p{L}])\\.?${AFTER}`, `${HOUSE}${STREET_TOO}(?![\\p{L}])\\.?(?=,? (?:${FLAT}|${CITY},? ${CODE})|, ${CITY}(?:[.,\\n]|$))${AFTER}`,
  `(?<=(?:[Aa]ddress(?: is|:)?|[Ll]ives? (?:at|on)|[Ss]hip (?:it )?to|[Dd]eliver(?: it)? to) )${HOUSE}${STREET_TOO}(?![\\p{L}])\\.?${AFTER}`,
  `(?<![가-힣])(?:${KO_AREA}[ ]){1,4}[가-힣0-9]{1,12}(?:로|길)(?:[ ]?\\d{1,4}(?:번)?길)?[ ]?\\d{1,4}(?:-\\d{1,4})?(?:번지)?(?!\\d|[ ]?(?:분|시|시간|명|개|원|번|월|일|년|주|배|차선|위|등|편|km|m|%))${KO_FLAT}`,
  `(?<![가-힣])(?:${KO_AREA}[ ]){1,4}(?:[가-힣]{1,6}\\d{0,2}(?:동|리|가)[ ])\\d{1,4}(?:-\\d{1,4})?(?:번지)?(?!\\d|[ ]?(?:분|시|시간|명|개|원|번(?!지)|월|일|년|주|배|층|호|가구|세대))${KO_FLAT}`,
  `(?:〒[ ]?\\d{3}-?\\d{4}[ \\u3000\\n]{0,4})?(?:東京都|北海道|(?:大阪|京都)府|${HAN}{2,3}県)?${HAN}{1,5}?[市区町村郡][一-龯ぁ-んァ-ヶー々]{1,14}?(?<![でのはにをがと第])[ ]?(?:[0-9０-９]{1,4}|[一二三四五六七八九十]{1,3})(?:丁目|番地|番(?!目)|[-－ー−‐](?=[0-9０-９]))(?:[ ]?[0-9０-９]{1,4}(?:番地?|号室?|[-－ー−‐](?=[0-9０-９]))?){0,4}(?![0-9０-９]*[月日時分倍人])(?:[ \\u3000]?[一-龯ぁ-んァ-ヶーA-Za-z]{2,15}(?:マンション|ビル|ハイツ|アパート|コーポ|荘|レジデンス|タワー)?[ \\u3000]?[0-9０-９]{1,4}(?:号室?|階))?`,
  "〒[ ]?\\d{3}-\\d{4}",
].map((pattern) => new RegExp(pattern, "gmu"));

/** All that the rules are sure of. Names that belong to the same person can come more than once. */
export function personalSpans(text: string): PersonalSpan[] {
  const found: PersonalSpan[] = [];
  const add = (kind: PersonalKind, start: number, value: string) => { const own = value.replace(/[\s.]+$/, ""); if (own) found.push({ start, end: start + own.length, kind }); };
  for (const { pattern, given } of LATIN) for (const match of text.matchAll(pattern)) { const name = latinName(match[0], given); if (name) add("person", match.index, name); }
  for (const pattern of [LATIN_OWNER, LATIN_DID]) for (const match of text.matchAll(pattern)) { const name = latinName(match[0], true); if (name) add("person", match.index, name); }
  for (const match of text.matchAll(LATIN_NEAR)) {
    const name = latinName(match[0], false), local = match[1]?.toLowerCase() ?? "";
    if (name?.includes(" ") && (GIVEN.has(name.split(" ")[0]!) || name.toLowerCase().split(" ").some((part) => part.length > 2 && local.includes(part)))) add("person", match.index, name);
  }
  if (/[가-힣]/.test(text)) for (const pattern of KOREAN) for (const match of text.matchAll(pattern)) if (!KO_WORDS.has(match[0])) add("person", match.index, match[0]);
  if (/[\u4e00-\u9fff]/.test(text)) for (const pattern of JAPANESE) for (const match of text.matchAll(pattern)) add("person", match.index, match[0]);
  for (const pattern of BIRTH) for (const match of text.matchAll(pattern)) add("birth", match.index, match[0]);
  for (const pattern of PLACE) for (const match of text.matchAll(pattern)) add("place", match.index, match[0]);
  return found;
}

/**
 * How the same person can stand somewhere else in the text without any sign: the whole name, and the given name when it is no other word.
 * A family name behind a title is one of its own already.
 */
export function namesFrom(value: string): string[] {
  const [first, second] = value.split(/\s+/);
  return second && GIVEN.has(first!) ? [value, first!] : [value];
}

/** In the calendar and in a list of tasks the name stands without a title: "Lunch with Ana Silva", "김민수 미팅". */
const IN_TITLES = [
  new RegExp(`(?<=(?<![\\p{L}])(?:with|w/|for|<>) )${CAP} ${CAP}(?![\\p{L}])`, "gu"),
  new RegExp(`(?<![가-힣])${KO_NAME}(?=[ ](?:미팅|면담|면접|상담|통화|식사|점심|저녁)(?:[^가-힣]|$))`, "gu"),
  new RegExp(`(?<!${HAN})${JA_FAMILY}(?=(?:と|との)(?:打ち合わせ|会議|面談|ランチ|食事|電話))`, "gu"),
];
/** Names of people out of the user's own notes, tasks and events. `text` can be long, `title` is one line. */
export function namesInRecord(title: string, text: string): string[] {
  const both = `${title}\n${text}`, found = personalSpans(both).filter(({ kind }) => kind === "person").map(({ start, end }) => both.slice(start, end));
  for (const [index, pattern] of IN_TITLES.entries()) for (const [name] of title.matchAll(pattern)) {
    const own = index === 0 ? latinName(name, true) : KO_WORDS.has(name) ? undefined : name;
    if (own) found.push(own);
  }
  // One word alone is too little to be looked for in everything that goes out.
  return [...new Set(found.filter((name) => (/[a-z]/i.test(name) ? name.includes(" ") : [...name].length > 2)))];
}
