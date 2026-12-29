import type { Dict } from "./en";

export const ko: Dict = {
  lang: "ko",
  htmlLang: "ko",
  otherLang: "en",
  otherLangLabel: "English",
  otherLangName: "영어로 보기",
  meta: {
    title: "Solum: 로컬 우선 AI 메모리, Claude Code와 Codex가 같이 쓰는 기억",
    description:
      "AI마다 처음부터 다시 설명하지 마세요. Solum은 로컬 우선 AI 메모리예요. 컴퓨터에서 보고 한 일을 내 기기에 기억하고, Claude Code와 Codex를 비롯한 AI 도구가 그 기억을 같이 써요. 개인은 무료, macOS 베타부터 시작해요.",
    privacyTitle: "개인정보, 로컬 우선 AI 메모리와 밖으로 나가는 것",
    privacyDescription:
      "Solum이 내 기기에 무엇을 남기고, AI에게 무엇이 가는지, 어떻게 동작하는지, 이 사이트가 무엇을 저장하는지 알려드려요.",
    licenseTitle: "라이선스",
    licenseDescription:
      "Solum은 개인의 비상업적 사용에 무료예요. 회사나 단체에서 쓰려면 별도 라이선스가 필요해요.",
    notFoundTitle: "페이지를 찾을 수 없어요",
    ogAlt: "Solum. 이제 그만. 메모리 걱정? 컨텍스트 걱정? 그만.",
  },
  nav: {
    day: "하루",
    forest: "기억",
    main: "주요 메뉴",
    privacy: "개인정보",
    companies: "기업 문의",
    waitlist: "먼저 써보기",
    skip: "본문으로 건너뛰기",
    theme: "화면 테마 바꾸기",
    home: "Solum 홈",
  },
  hero: {
    kicker: "AI가 너를 또 잊었다",
    titleA: "이제 그만.",
    titleB: "메모리 걱정? 컨텍스트 걱정?",
    titleB1: "메모리 걱정?",
    titleB2: "컨텍스트 걱정?",
    titleC: "그만.",
    lead:
      "네가 보고 한 일은 Solum이 네 기기에 기억해. Claude Code도 Codex도 그 기억을 같이 쓰니까, AI마다 처음부터 설명할 필요 없어.",
    note: "macOS 베타부터 열려요. 쓰는 기기를 골라두면 준비될 때 바로 알려드릴게요.",
    compare: {
      aria: "Solum이 없으면 AI마다 처음부터 묻고, Solum이 있으면 모든 AI가 기억 하나를 같이 써요.",
      beforeTag: "Solum 없을 때",
      before: [
        { who: "Claude Code, 새 채팅", say: "“죄송하지만 이전 맥락이 없어요.”" },
        { who: "Codex, 새 채팅", say: "“어디까지 했는지 다시 알려주시겠어요?”" },
        { who: "어떤 AI든, 다음 날 아침", say: "“무엇을 도와드릴까요?”" },
      ],
      afterTag: "Solum이 있으면",
      afterBig: "기억은 하나. 어떤 AI든 여기서 시작해.",
      afterNote: "기억은 네 기기에. 뭐가 나가는지는 네가 봐.",
    },
  },
  form: {
    emailLabel: "이메일",
    emailPlaceholder: "you@example.com",
    platformsLabel: "주로 쓰는 기기",
    submit: "먼저 써보기",
    sending: "보내는 중",
    joined: "등록됐어요. 쓰시는 기기에서 열리면 바로 알려드릴게요.",
    already: "이미 등록된 이메일이에요.",
    invalid: "이메일 주소를 한 번만 다시 확인해 주세요.",
    verify: "스팸 확인이 완료되지 않았어요. 다시 시도해 주세요.",
    limited: "잠시 요청이 많았어요. 몇 분 뒤에 다시 시도해 주세요.",
    error: "문제가 생겼어요. 잠시 뒤에 다시 시도해 주세요.",
    privacyNote: "이메일과 선택한 기기는 Solum 소식을 알리는 데만 써요.",
    privacyLink: "이 사이트가 저장하는 것",
    honeypot: "이 칸은 비워 두세요",
  },
  moments: {
    label: "하루",
    title: "이미 한 일을 왜 또 되짚어?",
    items: [
      {
        time: "아침",
        icon: "morning",
        title: "어제 멈춘 데서 바로 시작해요",
        body: "어디까지 했는지 더듬지 않아도 돼요. 커피가 식기 전에 어제 하던 일로 돌아가 있어요.",
      },
      {
        time: "오후",
        icon: "afternoon",
        title: "AI를 바꿔도 처음부터 말하지 않아요",
        body: "늘 쓰던 AI 말고 다른 AI를 열어도 괜찮아요. 지금 무슨 일을 하고 있는지 이미 알고 있거든요.",
      },
      {
        time: "저녁",
        icon: "evening",
        title: "“그거 어디서 봤더라?” 물어보면 돼요",
        body: "낮에 스쳐 본 글이 문득 떠오를 때가 있죠. 기억나는 만큼만 말하면 Solum이 찾아줘요.",
      },
    ],
  },
  forest: {
    label: "같이 쓰는 AI 메모리",
    title: "어제 한 일, 어제로 끝내지 마",
    body:
      "오늘 보고, 쓰고, 고민한 일은 네 기기 안 기억 하나에 남아. 다음 채팅도, 다음에 켜는 AI도 거기서 시작해.",
    shotAlt: "Solum 기억 화면, 한국어 다크 모드",
    shotCaption: "Solum 안의 기억 화면이에요. 샘플 작업 공간.",
  },
  trust: {
    label: "안심하고 쓰세요",
    title: "내 기억인데 왜 남의 서버에 둬?",
    body:
      "기억은 내 기기에 남고, AI에게 무엇이 가는지 언제든 직접 볼 수 있어요. 개인은 구독료 없이 무료로 써요.",
    points: [
      {
        icon: "device",
        title: "내 기기에 남아요",
        body: "내가 보고 한 일은 남의 서버가 아니라 내 기기 안에 보관해요.",
      },
      {
        icon: "eye",
        title: "훤히 보여요",
        body: "AI에게 어떤 내용이 전달되는지 언제든 눈으로 확인할 수 있어요.",
      },
      {
        icon: "free",
        title: "개인은 무료예요",
        body: "원래 쓰던 AI 계정을 그대로 쓰면 돼요. Solum 구독료는 없어요.",
      },
    ],
    moreLink: "자세히 어떻게 동작하는지 보기",
  },
  platforms: {
    label: "함께하는 기기",
    title: "macOS 베타부터. 여기서 안 끝나",
    body:
      "macOS 베타로 먼저 만나고, Windows, Linux, iOS, Android로 넓혀가요. 내 기기끼리만 비공개로 이어지도록 준비하고 있어요.",
    items: [
      { id: "macos", name: "macOS", status: "베타 먼저", primary: true },
      { id: "windows", name: "Windows", status: "준비 중", primary: false },
      { id: "linux", name: "Linux", status: "준비 중", primary: false },
      { id: "ios", name: "iOS", status: "준비 중", primary: false },
      { id: "android", name: "Android", status: "준비 중", primary: false },
    ],
  },
  companies: {
    label: "회사와 팀",
    title: "팀에서도 쓰고 싶다면",
    body:
      "혼자 쓸 때는 무료예요. 회사나 팀에서 함께 쓰고 싶거나 기업 라이선스가 궁금하다면 편하게 이야기 남겨주세요.",
    licenseLink: "라이선스 요약 보기",
    form: {
      company: "회사 또는 단체",
      companyPlaceholder: "회사나 단체 이름",
      name: "이름",
      namePlaceholder: "담당자 이름",
      email: "업무용 이메일",
      emailPlaceholder: "you@company.com",
      size: "팀 규모",
      sizes: [
        ["", "선택해 주세요"],
        ["1-10", "1~10명"],
        ["11-50", "11~50명"],
        ["51-200", "51~200명"],
        ["201-1000", "201~1,000명"],
        ["1000+", "1,000명 이상"],
      ],
      message: "어떤 방식으로 쓰고 싶으신가요?",
      messagePlaceholder: "짧게 남겨주셔도 충분해요.",
      submit: "문의 보내기",
      sending: "보내는 중",
      sent: "감사해요. 문의를 잘 받았어요. 확인하고 답장드릴게요.",
      invalid: "표시된 칸을 확인해 주세요.",
      verify: "스팸 확인이 완료되지 않았어요. 다시 시도해 주세요.",
      limited: "잠시 요청이 많았어요. 몇 분 뒤에 다시 시도해 주세요.",
      error: "문제가 생겼어요. 잠시 뒤에 다시 시도해 주세요.",
      privacyNote: "남겨주신 내용은 문의에 답하는 데만 써요.",
    },
  },
  closing: {
    title: "AI 기억력까지 네가 챙기지 마",
    note: "이메일과 쓰는 기기만 남겨두면, 차례가 됐을 때 바로 알려드릴게요.",
  },
  footer: {
    tagline: "개인은 무료예요. 기업은 문의해 주세요.",
    privacy: "개인정보와 동작 방식",
    license: "라이선스",
    github: "GitHub에서 소유자 보기",
  },
  privacy: {
    kicker: "개인정보와 동작 방식",
    title: "무엇이 남고, 무엇이 나가는지 알려드려요",
    updated: "2026년 12월 기준",
    sections: [
      {
        h: "내 기기에 남는 것",
        p: [
          "Solum은 노트, 할 일, 회의, 대화, 기억을 모두 내 컴퓨터 안의 작업 폴더에 보관해요. 백그라운드 서비스(solumd)도 내 컴퓨터 안에서만 동작해요.",
          "기억은 하루의 기록부터 오래 유지되는 맥락까지 일반 Markdown 파일로 차곡차곡 저장해요. 원하면 어떤 편집기로도 직접 열어보고 고칠 수 있고, Obsidian·Notion 노트나 ChatGPT·Claude 대화 내보내기도 가져올 수 있어요.",
          "기억을 검색하는 과정은 내 기기 안에서만 돌고 밖으로 나가지 않아요.",
        ],
      },
      {
        h: "AI와 연결되는 방식, 밖으로 나가는 것",
        p: [
          "Solum에 별도 AI 구독료를 낼 필요는 없어요. Claude Code, Codex, 로컬 Ollama 모델 등 원래 쓰던 AI 도구와 계정을 그대로 연결하고, 다른 호환 에이전트도 로컬 MCP 서버로 같은 기억을 읽을 수 있어요.",
          "클라우드 AI 모델에 요청할 때만 그 요청에 필요한 맥락이 내 계정으로 해당 제공사에 전달돼요. 로컬 모델이나 오프라인 검색은 네트워크로 아무것도 보내지 않아요.",
          "앱 안의 기록 화면에서 언제, 어떤 AI 도구로, 무슨 내용이 전달됐는지 전부 직접 확인할 수 있어요. 이 기록도 내 기기에만 남아요.",
        ],
      },
      {
        h: "지원 기기와 동기화",
        p: [
          "macOS 데스크톱 베타부터 시작하고, Windows·Linux 데스크톱 빌드와 내 컴퓨터와 페어링하는 iOS·Android 앱이 차례로 이어져요.",
          "내 기기 사이 동기화는 종단간 암호화 방식으로 설계되고 있어요. 내가 이미 쓰는 동기화 폴더나 기기 간 직접 연결을 쓰며, 기본적으로 Solum 클라우드에 내 데이터를 보관하지 않아요.",
        ],
      },
      {
        h: "사용 기록과 오류 보고",
        p: [
          "현재 빌드는 사용 기록이나 오류 보고를 전혀 보내지 않아요. 정식 배포 전, 첫 설정 화면에서 사용자가 직접 켜는 선택형 익명 오류 보고를 추가할 예정이에요. 동의하지 않으면 켜지지 않아요.",
        ],
      },
      {
        h: "이 웹사이트가 저장하는 것",
        p: [
          "웨이트리스트에 등록하면 이메일 주소, 선택한 기기, 등록 시각, 페이지 언어, 기본 유입 경로와 국가 정보를 저장해요. 어떤 기기를 먼저 기다리시는지 파악하고 출시 소식을 전하는 데만 써요.",
          "기업 문의를 보내면 회사, 이름, 업무용 이메일, 팀 규모, 메시지를 답변을 위해 저장해요.",
          "스팸을 막기 위해 Cloudflare Turnstile을 쓰고, IP 주소를 알아볼 수 없게 바꾼 값으로 짧은 기간 횟수만 확인해요. 글꼴은 이 사이트에서 직접 제공하며, 외부 분석이나 추적 스크립트는 쓰지 않아요.",
          "보낸 내용을 확인하거나 지우고 싶다면 GitHub으로 소유자에게 연락해 주세요.",
        ],
      },
    ],
  },
  license: {
    kicker: "라이선스",
    title: "개인 사용은 무료예요",
    lead: "쉽게 풀어 쓴 요약이에요. 실제 기준은 앱과 함께 제공되는 라이선스 원문이에요.",
    rows: [
      ["개인", "본인의 개인적, 비상업적 사용에는 무료예요."],
      ["회사와 단체", "직원이나 계약자가 업무에 쓰는 경우를 포함해 별도의 서면 라이선스가 필요해요."],
      ["허락 없이 할 수 없는 것", "앱을 복사하거나 재배포, 수정, 역공학, 판매, 대여하거나 다른 사람에게 서비스로 제공하는 일이에요."],
      ["서드파티 구성 요소", "포함된 소프트웨어와 글꼴은 각자의 라이선스를 따라요."],
      ["보증", "별도 보증 없이 있는 그대로 제공돼요."],
    ],
    contact: "기업 라이선스는 홈의 기업 문의 양식을 쓰거나 GitHub으로 소유자에게 연락해 주세요.",
    formLink: "기업 문의 양식",
  },
  notFound: {
    title: "여기에는 페이지가 없어요",
    body: "오래된 링크일 수 있어요. 홈에서 웨이트리스트를 확인할 수 있어요.",
    link: "홈으로 가기",
  },
};
