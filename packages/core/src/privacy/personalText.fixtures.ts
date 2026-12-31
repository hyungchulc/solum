/**
 * Made-up messages, to count what the rules of `personalText.ts` find. What is personal stands in double brackets, with a letter for its
 * kind: n a name, a an address, b a date of birth. Nobody in here is real, and well-known people are only in what must be left alone.
 * The rules were tuned on `tuned`, and never on `fresh`, so only the second says how they do on text that nobody has looked at.
 */
export interface PersonalSet { hits: string[]; clean: string[] }

export const tuned: Record<"en" | "ko" | "ja", PersonalSet> = {
  en: {
    hits: [
      "Please write a reminder for Dr. [[n:Hollis]] about the results.", "My name is [[n:Tobias Wren]] and I need a cover letter.", "Dear [[n:Marlene]],\nthank you for the flowers.",
      "Draft a reply to my colleague [[n:Priya Raman]]: the meeting moves to 3 pm.", "Best regards,\n[[n:Owen Tillman]]", "Call [[n:Rebecca]] back about the contract.",
      "[[n:Daniel Okafor]] <d.okafor@example.com> asked for the invoice.", "[[n:Laura Pike]], 415-555-0132, wants a refund.", "I live at [[a:482 Maple Grove Road, Dayton, OH 45402]].",
      "Ship it to [[a:19 Kestrel Lane, Bristol, BS1 4QA]] please.", "My date of birth is [[b:March 3, 1988]].", "DOB: [[b:07/21/1979]]", "I was born on [[b:12 May 1990]] in a small town.",
      "Name: [[n:Celia Marsh]]\nDate of birth: [[b:1984-11-02]]\nAddress: [[a:7 Orchard Street, Apt 4B]]", "What should I get for [[n:Sarah]]'s birthday?", "Hi [[n:Kevin]],\ncan we talk tomorrow?",
      "My therapist [[n:Joanna Lisk]] said I should rest.", "Meeting with [[n:Victor Lang]] at 10.", "Our landlord Mr. [[n:Pruitt]] raised the rent.", "This is [[n:Hannah]] from the second floor.",
      "Write a thank-you note to Mrs. [[n:Delacroix]] for dinner.", "Remind [[n:Jason]] to bring the keys.", "my sister [[n:Nora]] is getting married", "[[n:Emily Stroud]] (emily.stroud@example.org) can sign it.", "I spoke with [[n:Marcus Bell]] yesterday about the lease.",
      "To: [[n:Karen Holt]]\nSubject: Leave", "Ask Prof. [[n:Lindqvist]] whether the date works.", "The patient, [[n:Grace Hill]], has a fever.", "Is [[n:Tina]] coming to the party?", "Send the parcel to [[a:1207 W. Birch Avenue, Boise, ID 83702]].", "My address is [[a:Flat 3, 22 Harrow Close, Leeds]].",
      "Her birthday is [[b:June 9]].", "Birthdate: [[b:9 June 1995]]", "I'm [[n:Paul Drexler]], your new neighbor.", "Cheers,\n[[n:Mia]]", "[[n:Ravi Menon]]'s phone number changed.", "Lunch with [[n:Sophie Tran]] on Tuesday", "My cousin [[n:Bo]] needs a job.", "[[n:Oliver Kemp]]: +44 20 7946 0958", "Summarize what [[n:Helen Brandt]] wrote to us.",
    ],
    clean: [
      "Who was Marie Curie?", "Compare the plays of William Shakespeare with those of Christopher Marlowe.", "Explain what Steve Jobs did at Apple in 1997.", "What does Dr. Pepper taste like?",
      "I am happy with the result.", "Dear Hiring Manager,\nI am writing to apply.", "Hi there,\nplease check this.", "Thanks,\nThe Support Team", "Write a function that returns 42 Main results.",
      "Turn left on Main Street after 200 meters.", "The company was founded on March 3, 1988.", "Albert Einstein was born on March 14, 1879.", "My boss Monday told me to finish by Friday.", "Set 3 Large Way points on the map.",
      "Call the API and return JSON.", "Meet the deadline on 12 May 2026.", "The 5 Best Drive tools compared.", "Our manager wants a report about New York City.", "What is the capital of Georgia?", "Is Paris nice in May?",
      "Name: Untitled document 3", "From: noreply@example.com", "Email Marketing for beginners, 2024 edition", "The Alice Springs desert", "She read Alice's Adventures in Wonderland.", "Version 10.2.3 was released 2024-03-05.",
      "I'm Legend is a film.", "Read War and Peace by Leo Tolstoy.", "Customer Service: 1-800-555-0199", "Fix the bug in Router.tsx line 120.",
      "Who is the president of France?", "Summarize the biography of Frida Kahlo.", "Is Charlotte bigger than Austin?", "What did Alan Turing invent?", "Hello World in Python", "Dear Customer,\nyour order shipped.", "Best,\nAcme", "Our teacher said we need a pencil.",
      "Call me when it is done.", "The meeting with Finance is at 3.", "I was born in the nineties.", "The war ended on 2 September 1945.", "Walk down Abbey Road.", "Take 2 Green Tea bags.", "Dr. Strangelove is a comedy.", "My brother Android phone is slow.", "Reply All was a podcast.", "Text Editor settings", "Talk to Sales about the price.",
      "What are the works of Jane Austen?", "The 10 Downing results", "Speak French with me.", "From: Berlin To: Munich", "Name: Project Phoenix", "Contact: Support Desk", "Explain the Monty Hall problem.", "His friend was late.", "Interview Questions for a nurse", "Thanks, that works.", "Convert 5 St to pounds.",
    ],
  },
  ko: {
    hits: [
      "[[n:김도윤]] 씨한테 회의 시간 바꿔달라고 메일 써줘", "내일 [[n:박서준]] 과장님이랑 점심 먹기로 했어", "[[n:이하은]]에게 생일 선물로 뭐가 좋을까?", "제 이름은 [[n:최민재]]입니다. 자기소개서 봐주세요.",
      "저는 [[n:정유나]]라고 합니다.", "친구 [[n:한지우]]가 이사한대", "[[a:서울특별시 강남구 가온로 152]]로 보내줘", "주소는 [[a:경기도 성남시 분당구 누리로 25번길 11, 302동 1104호]]예요", "생년월일: [[b:1991년 4월 7일]]",
      "생일이 [[b:1988-12-03]]이라 곧이야", "저는 [[b:1985년 2월 14일]]생입니다", "성명: [[n:윤가온]]\n연락처: 010-1234-5678", "[[n:오세훈]] 교수님께 추천서 부탁드리는 메일", "우리 딸 [[n:강예린]]이 열이 나",
      "[[n:남궁민수]] 님, 예약이 확인되었습니다.", "수령인: [[n:조은서]]", "[[a:부산시 해운대구 한빛동 737-32번지]]에 살아요", "[[n:신동엽]] 팀장님 결재가 필요해", "[[n:임채원]]이라는 사람이 전화했어", "[[n:송재희]]한테 고맙다고 답장해줘",
      "[[n:권나영]] 대리님께 휴가 신청 메일 써줘", "어제 [[n:문지호]]랑 싸웠어", "[[n:서다인]] 선생님 수업이 어려워", "남편 [[n:류승우]]는 땅콩 알레르기가 있어", "받는 사람: [[n:홍채윤]]", "[[n:배준영]]님이 신청했습니다", "[[n:안소희]] 씨 전화번호 바뀌었대", "제 이름은 [[n:전하람]]이에요",
      "[[a:대전광역시 유성구 새빛로 88-5, 2층]]에서 만나", "집은 [[a:전주시 덕진구 솔내1길 14]]야", "아버지 생신은 [[b:1957년 9월 30일]]이야", "생일은 [[b:5월 20일]]", "[[b:1999.08.15]]생이에요", "담당자 [[n:구본석]]에게 전달해줘", "[[n:민경태]]라는 분이 찾아왔어",
      "[[n:유하린]] 결혼식 축사 써줘", "예금주 [[n:노은채]]", "나는 [[n:차은호]]야", "[[n:허윤]] 씨 어디 갔어?", "아들 [[n:심도현]]이 다쳤어",
    ],
    clean: [
      "이순신 장군은 어떤 사람이었어?", "정수기 필터 교체 방법 알려줘", "강아지한테 초콜릿 줘도 돼?", "고양이에게 좋은 사료 추천해줘", "세종대왕은 언제 태어났어?", "배우자에게 증여하면 세금이 얼마야?", "저는 한국인입니다",
      "친구 이야기를 소설로 써줘", "앞으로 3일 동안 비가 온대", "서울로 가는 기차표 예매", "회의는 2025년 3월 4일이야", "이재민에게 기부하는 방법", "유치원 선생님께 드릴 선물", "마음대로 10개 골라줘", "제대로 2번 확인해줘",
      "손님에게 보낼 안내문", "고객님께 보낼 사과 메일", "이용자에게 알림 보내기", "강남구 맛집 5곳", "서울시 인구 940만 명", "동생 이유식 만들기", "주인님 말투로 써줘", "문재인 대통령의 임기", "전기차 보조금 신청",
      "수도권으로 30분 걸리는 곳", "우리 팀장님이 화났어", "이산화탄소 배출량", "신입생에게 추천하는 책", "정리해 줘", "해바라기씨 볶는 법",
      "김치찌개 끓이는 법", "이번 주말 날씨 어때?", "장영실의 발명품", "조선 시대에 대해 알려줘", "구매자에게 환불 안내", "손흥민의 골 기록", "한강로 가는 길", "새로 3개 추가해줘", "2024년 12월 25일은 무슨 요일이야?", "전문가에게 물어보는 게 좋을까?", "유재석이 진행한 프로그램", "오징어 게임 줄거리",
      "신경과 전문의에게 갈까?", "하나도 모르겠어", "강원도 여행 코스", "진행자에게 줄 대본", "민주주의란 무엇인가", "우리 형이 군대 갔어", "선생님께 드리는 편지", "도로 5km 구간", "배달 기사님께 메모 남기기", "차선이 4개인 도로", "성인에게 필요한 수면 시간", "국세청 홈택스 사용법", "채식주의자 식단", "공무원 시험 일정", "부산시 해운대구 카페 3곳",
      "주의사항에 대해 설명", "임산부에게 좋은 운동", "정신과 상담 비용",
    ],
  },
  ja: {
    hits: [
      "[[n:田中]]さんにお礼のメールを書いて", "明日[[n:佐藤健一]]部長と会議です", "私の名前は[[n:山本美咲]]です", "[[n:鈴木 太郎]]様\nいつもお世話になっております。", "株式会社みどりの[[n:高橋]]と申します", "住所は[[a:東京都渋谷区神南1-19-11]]です",
      "[[a:〒150-0041 東京都渋谷区神南1丁目19番11号 パークビル201号室]]に送って", "生年月日: [[b:1990年5月3日]]", "[[b:昭和63年2月1日]]生まれです", "友人の[[n:小林]]が引っ越した", "[[n:中村翔太]]くんの宿題を見て", "誕生日は[[b:4月12日]]です",
      "氏名: [[n:渡辺 さくら]]", "[[n:林]]さんに電話する", "[[n:伊藤]]先生に質問したい", "上司の[[n:加藤]]に相談した", "[[a:大阪府大阪市北区梅田3丁目1番3号]]の会社", "[[n:吉田花子]]から返事が来た",
      "[[n:松本]]さんの誕生日プレゼントは何がいい？", "[[n:井上直樹]]先生のレポート", "はじめまして、[[n:清水]]と申します", "お名前: [[n:森 健太]]", "妻の[[n:裕子]]は卵が食べられない", "担当の[[n:藤井]]から連絡がありました", "[[n:阿部]]課長に休みをお願いする", "[[a:神奈川県横浜市西区みなとみらい2-3-1]]に引っ越した",
      "住所: [[a:京都府京都市中京区寺町通7番地]]", "[[b:1985/07/22]]生まれ", "生年月日は[[b:平成5年10月9日]]", "[[n:斎藤大輔]]に返事を書いて", "[[n:ジョンソン]]さんと会った", "息子の[[n:悠斗]]が熱を出した", "[[n:長谷川]]様宛ての請求書", "昨日[[n:木村]]さんと飲んだ", "[[n:橋本 陽子]]の履歴書", "[[n:岡田]]くんに貸した本",
    ],
    clean: [
      "東京都の人口は？", "関係者様へのお知らせを書いて", "石川県のおすすめを教えて", "千葉駅から3分", "織田信長はどんな人？", "お客さんへの返信", "皆さんにお知らせ", "2025年3月4日に会議がある", "福島の桃は美味しい", "山口県の天気", "田中角栄の政策を説明して",
      "森林の役割について", "中野区の図書館 5か所", "会社の部長に送るメール", "先生に質問したい", "お母さんへの手紙", "第3回大会の結果", "渋谷区の1-2月の統計", "本田技研工業の歴史", "上野動物園のパンダ", "東京タワーの高さは333メートル", "夏目漱石の生まれた年は？", "千葉市は1921年1月1日に生まれた市です", "林業について教えて",
      "お医者さんに聞くことリスト", "山田電機の営業時間", "大阪市の区は24ある", "徳川家康の生涯", "東京駅の1番線", "皆様へ", "店員さんの対応", "渡辺通り駅はどこ？", "太田市の人口", "2-3人で行く", "森の中を歩く", "新宿区で3番目に高いビル", "田んぼの作り方", "宮崎駿の映画", "原先の計画", "関数を書いて", "東京都知事選挙", "谷の深さは？", "青木ヶ原樹海", "昭和64年1月7日に何があった？", "誕生日ケーキの作り方", "中山道の宿場", "北海道の広さ", "大学の先輩に送るメール",
    ],
  },
};

export const fresh: typeof tuned = {
  en: {
    hits: [
      "Can you proofread my letter to Ms. [[n:Abernathy]]?", "Tell [[n:Megan]] I will be late.", "My husband [[n:Peter]] lost his job last week.", "[[n:Julian Foss]] called me about the roof.", "Is [[n:Quentin]] allergic to nuts?", "Our accountant, [[n:Dora Whitlock]], needs the receipts.",
      "Reply to [[n:Natalie Rhodes]] that we accept.", "Hello [[n:Amanda]],\nhere are the notes.", "Pick me up at [[a:3310 Ellsworth Drive, Tampa, FL 33602]].", "The office moved to [[a:88 Fenwick Road, Suite 210]].", "I grew up at [[a:5 Quarry Lane]].", "I was born [[b:1992-08-30]], so how old am I?",
      "Passenger: [[n:Leon Abara]]", "Meet [[n:Samantha]] and [[n:Greg]] at noon.", "Dr. [[n:Yamamoto]] changed my dose.", "my son's birthday is [[b:October 11th]]", "From: [[n:Irene Castell]] <irene@example.net>", "Sincerely,\n[[n:Bartholomew Crane]]", "What did [[n:Dana]] say about the budget?", "[[n:Omar Haddad]], +1 312 555 0147", "My roommate [[n:Zoe]] never cleans.", "Write a poem for my grandmother [[n:Ruth]].",
    ],
    clean: [
      "Give me a summary of Pride and Prejudice.", "How did Nelson Mandela end apartheid?", "Plan a trip to San Francisco and Santa Cruz.", "Was Queen Victoria tall?", "Dear Santa,\nI want a train.", "Hi Claude, write a haiku.", "Regards from sunny Spain", "Their client Portal is down.", "Explain Dijkstra's algorithm.", "Rename the column to Full Name: Text.",
      "Meet the Fockers is a film.", "Our teacher Union meets in June.", "The 2 Broad Street stations", "I am German.", "This is Sparta!", "Call of Duty tips", "What happened on July 4, 1776?", "To: do list for Monday", "Contact: see page 4", "Call Center software compared", "Alexander Hamilton the musical", "Compare Python 3.11 and 3.12 on 2 Intel Core machines.", "Best Buy opening hours", "Thanks!\nSent from my iPhone", "Dr. No was released in 1962.", "Who wrote Emma?", "Email Outlook settings", "Speak to Me by Pink Floyd", "Table 3: Lane Way results", "The winner was born in 1990.", "My doctor Appointment app crashed.", "Lincoln Road Mall in Miami",
    ],
  },
  ko: {
    hits: [
      "[[n:고은별]] 실장님께 보낼 견적서 메일", "[[n:양태경]]이 오늘 못 온대", "아내 [[n:백수진]] 생일 선물 추천해줘", "[[n:조하늘]] 님께 안내 문자 보내줘", "나는 [[n:우현석]]이라고 해", "고객 [[n:추민아]]가 환불을 요청했어", "[[n:이서진]]하고 같이 갈 식당 찾아줘", "[[n:김하은]]은 왜 화났을까?",
      "보내는 분: [[n:원지안]]", "[[a:인천광역시 연수구 바다로 210, 505동 1203호]]로 배송해줘", "[[a:충청북도 청주시 상당구 은행나무길 7]]에 살아", "내 생일은 [[b:11월 3일]]이야", "생년월일 [[b:19870619]]", "[[n:도지원]] 선배랑 술 마셨어", "[[n:최윤아]] 전화번호 저장해줘", "우리 형 [[n:박건우]]가 결혼해", "[[n:정다은]]씨, 안녕하세요", "어머니 성함은 [[n:한미숙]]이고 연세는 70이야", "[[n:강태오]] 변호사님 상담 내용 정리해줘", "[[n:나예은]]께 감사 인사 전해줘", "[[n:선우진]] 대리가 휴가래",
    ],
    clean: [
      "된장찌개랑 같이 먹기 좋은 반찬", "이재용 회장의 경영 철학", "유산균은 언제 먹어?", "지도자에게 필요한 자질", "아이유 노래 추천", "한강 공원 산책로 3곳", "오늘 저녁 메뉴 추천", "김유신과 계백", "공인중개사에게 주는 수수료", "성실한 사람의 특징", "신한은행 고객센터 번호", "대표님께 올리는 보고서 양식", "사장님이 싫어하는 말", "환경미화원에게 감사 편지", "세계 인구 순위", "반려견과 함께 여행",
      "주식 시장 동향", "이번에 새로 1개 샀어", "조선 왕조 계보", "도서관 이용 시간", "우리 이웃에게 떡 돌리기", "나무위키 사용법", "전주시 덕진구 날씨", "경찰서로 10분 거리", "문장 다듬어줘", "2026년 1월 1일 일출 시간", "원장님께 드릴 말씀", "남성에게 흔한 질병", "여성에게 좋은 영양제", "박물관 입장료", "임진왜란은 1592년 5월 23일에 시작했다", "이등병에게 보내는 편지", "안내 문구 3개 써줘", "정월대보름 풍습",
    ],
  },
  ja: {
    hits: [
      "[[n:石井]]さんからの依頼を整理して", "[[n:村上達也]]課長の送別会", "[[n:宮崎]]と申します。よろしくお願いします。", "名前は[[n:西村 香織]]です", "娘の[[n:陽菜]]の宿題", "同僚の[[n:近藤]]がミスをした", "[[n:スミス]]先生の授業", "[[n:三浦]]くんとけんかした", "[[n:後藤]]主任に報告する", "[[a:福岡県福岡市中央区天神2-11-3]]の店", "[[a:〒060-0001 北海道札幌市中央区北1条西2丁目5番地]]", "[[b:2001年12月24日]]生まれの弟",
      "誕生日が[[b:8月9日]]なので", "[[n:平野]]は今日休みです", "[[n:遠藤健一]]の住所を教えて", "受取人: [[n:坂本 亮]]", "取引先の[[n:大塚]]へメール", "[[n:原]]さんに謝りたい", "[[n:小野寺]]さんに聞いて", "[[n:山下]]部長、お疲れ様です",
    ],
    clean: [
      "日本の首都はどこ？", "コンビニの店員さん", "福岡市の観光地", "石川啄木の短歌", "清水寺への行き方", "高橋留美子の作品", "東京都庁の展望台", "ドライバーさんへのお礼", "部長に怒られた", "読者の皆様に感謝", "第2次世界大戦の原因", "山田うどんのメニュー", "3丁目の夕日", "社長の仕事", "宮本武蔵の五輪書", "松本城の歴史", "2020年4月1日に施行された法律", "林檎の育て方", "お子さんの成長", "この関数の引数は2-3個", "奈良県の鹿", "神様はいますか", "お隣さんがうるさい", "今井町の町並み", "大野市の名物", "前田利家の生涯", "患者さんへの説明文",
    ],
  },
};
