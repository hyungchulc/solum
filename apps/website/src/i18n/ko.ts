import type { Dict } from "./en";

export const ko: Dict = {
  lang: "ko",
  htmlLang: "ko",
  otherLang: "en",
  otherLangLabel: "English",
  otherLangName: "영어로 보기",
  meta: {
    title: "Solum | AI한테 또 자기소개? 나를 기억하는 AI 메모리",
    description: "새 채팅마다 또 자기소개하고 있나요? Solum은 내 기기에 기억을 저장하고, Claude Code, Codex 등 여러 AI가 그 기억을 함께 쓰는 개인 AI 작업 공간이에요. 개인은 무료. macOS, Windows, Linux, iOS, Android 사전 신청 중.",
    privacyTitle: "내 기억은 내 곁에",
    privacyDescription: "Solum이 내 기기에 보관하는 정보와 AI에 보내는 정보, 이 사이트가 저장하는 사전 신청 정보를 공개해요.",
    licenseTitle: "개인은 무료",
    licenseDescription: "Solum은 개인의 비상업적 사용에 무료예요. 회사나 단체에서 쓰려면 별도 라이선스가 필요해요.",
    notFoundTitle: "이 페이지는 기억에 없네요",
    ogAlt: "Solum. AI한테 또 자기소개? 이번이 마지막이에요.",
    ogTitle: "AI한테 또 자기소개? 이번이 마지막이에요.",
    ogDescription: "쓰는 AI는 달라도 기억은 하나. 나를 기억하는 Solum."
  },
  nav: {
    day: "Solum 소개",
    forest: "기억",
    main: "주요 메뉴",
    privacy: "개인정보",
    companies: "팀",
    waitlist: "사전 신청",
    skip: "본문으로 건너뛰기",
    theme: "화면 테마 바꾸기",
    home: "Solum 홈"
  },
  hero: {
    kicker: "나를 기억하는 AI 작업 공간, Solum",
    titleA: "AI한테 또 자기소개?",
    titleB: "이번이 마지막이에요.",
    lead: "AI를 바꿔도, 하던 이야기부터.\n기억은 내 기기에, 개인 사용은 무료.",
    note: "사전 신청하면 출시 소식을 알려드려요. 첫 베타는 macOS, 그다음은 다른 기기 차례예요.",
    compare: {
      aria: "Solum이 없으면 AI마다 처음부터 다시 묻지만, Solum이 있으면 쓰던 AI들이 기억 하나를 함께 써요.",
      beforeTag: "매번 같은 아침",
      before: [
        {
          who: "새 채팅",
          say: "“죄송한데, 무슨 얘기였죠?”"
        },
        {
          who: "다른 AI",
          say: "“저는 처음 듣는 내용인데요.”"
        },
        {
          who: "다음 날 아침",
          say: "“무엇을 도와드릴까요?”"
        }
      ],
      afterTag: "Solum과 함께",
      afterBig: "“어제 하던 거,\n이어서 할까요?”",
      afterNote: "모든 AI가 같은 기억에서 시작해요."
    },
    cta: "가장 먼저 만나보기",
    secondary: "Solum 둘러보기",
    devices: "macOS · Windows · Linux · iOS · Android"
  },
  form: {
    emailLabel: "이메일",
    emailPlaceholder: "you@example.com",
    platformsLabel: "어디서 만나볼까요?",
    submit: "자리 맡아두기",
    sending: "등록 중",
    joined: "이메일, 잘 기억해 뒀어요. 내 기기에서 Solum이 열리면 알려드릴게요.",
    already: "이미 자리를 맡아두셨어요.",
    invalid: "이메일 주소가 맞는지 확인해 주세요.",
    verify: "스팸 확인이 완료되지 않았어요. 다시 시도해 주세요.",
    limited: "잠시 요청이 많았어요. 몇 분 뒤에 다시 시도해 주세요.",
    error: "문제가 생겼어요. 잠시 뒤에 다시 시도해 주세요.",
    privacyNote: "이메일과 선택한 기기는 Solum 소식을 전하는 데만 써요.",
    privacyLink: "수집 정보",
    honeypot: "이 칸은 비워 두세요"
  },
  moments: {
    label: "Solum을 쓰면",
    title: "이제야, 말이 통해요.",
    items: [
      {
        time: "아침",
        icon: "morning",
        title: "커피 한 모금, 그리고 시작.",
        body: "어제 하던 일을 바로 이어서 해요."
      },
      {
        time: "오후",
        icon: "afternoon",
        title: "AI를 바꿔도 알아들어요.",
        body: "Claude Code와 Codex가 기억을 함께 써요."
      },
      {
        time: "저녁",
        icon: "evening",
        title: "“그거 뭐였더라?”",
        body: "제목을 잊었어도 기억나는 장면으로 찾아요."
      }
    ]
  },
  forest: {
    label: "하나의 기억",
    title: "AI는 여럿. 내 기억은 하나.",
    body: "본 것, 쓴 것, 나눈 이야기. 쌓일수록 더 나를 아는 Solum.",
    shotAlt: "Solum의 한국어 기억 화면",
    shotCaption: "Solum 기억 화면 (예시)"
  },
  trust: {
    label: "내 기억의 주인",
    title: "기억력은 좋게.\n입은 무겁게.",
    body: "내 기억의 주인은 나니까요.",
    points: [
      {
        icon: "device",
        title: "내 기기에 차곡차곡",
        body: "기억은 내 기기에 저장돼요."
      },
      {
        icon: "eye",
        title: "보내는 내용은 투명하게",
        body: "AI에 보낸 내용을 직접 확인해요."
      },
      {
        icon: "free",
        title: "개인은 무료",
        body: "쓰던 AI 계정 그대로. Solum 구독료는 없어요."
      }
    ],
    moreLink: "개인정보 보호 알아보기"
  },
  platforms: {
    label: "지원 기기",
    title: "내가 쓰는 기기에서 만나요.",
    body: "데스크톱부터 휴대폰까지. 쓰는 기기의 출시 소식을 먼저 받아보세요.",
    items: [
      {
        id: "macos",
        name: "macOS",
        status: "첫 베타",
        primary: true
      },
      {
        id: "windows",
        name: "Windows",
        status: "출시 예정",
        primary: false
      },
      {
        id: "linux",
        name: "Linux",
        status: "출시 예정",
        primary: false
      },
      {
        id: "ios",
        name: "iOS",
        status: "출시 예정",
        primary: false
      },
      {
        id: "android",
        name: "Android",
        status: "출시 예정",
        primary: false
      }
    ]
  },
  companies: {
    label: "팀과 기업",
    title: "팀의 AI와도, 아는 사이로.",
    body: "팀에서 Solum을 쓰고 싶다면 이야기를 들려주세요. 기업용 라이선스를 안내해 드릴게요.",
    licenseLink: "이용 조건 보기",
    form: {
      company: "회사 또는 단체",
      companyPlaceholder: "회사나 단체 이름",
      name: "이름",
      namePlaceholder: "담당자 이름",
      email: "업무용 이메일",
      emailPlaceholder: "you@company.com",
      size: "팀 규모",
      sizes: [
        [
          "",
          "선택해 주세요"
        ],
        [
          "1-10",
          "1~10명"
        ],
        [
          "11-50",
          "11~50명"
        ],
        [
          "51-200",
          "51~200명"
        ],
        [
          "201-1000",
          "201~1,000명"
        ],
        [
          "1000+",
          "1,000명 이상"
        ]
      ],
      message: "우리 팀 이야기",
      messagePlaceholder: "어떻게 쓰고 싶은지 편하게 적어주세요.",
      submit: "이야기 보내기",
      sending: "보내는 중",
      sent: "잘 받았어요. 곧 답장드릴게요.",
      invalid: "표시된 칸을 확인해 주세요.",
      verify: "스팸 확인이 완료되지 않았어요. 다시 시도해 주세요.",
      limited: "잠시 요청이 많았어요. 몇 분 뒤에 다시 시도해 주세요.",
      error: "문제가 생겼어요. 잠시 뒤에 다시 시도해 주세요.",
      privacyNote: "문의에 답장할 때만 사용해요."
    }
  },
  closing: {
    title: "다음 대화부터,\n바로 본론.",
    note: "이메일 한 줄이면 끝. 출시 소식은 Solum이 챙길게요."
  },
  footer: {
    tagline: "AI는 여럿. 내 기억은 하나.",
    privacy: "개인정보",
    license: "라이선스",
    github: "GitHub"
  },
  privacy: {
    kicker: "개인정보와 동작 방식",
    title: "내 기억은, 내 곁에.",
    updated: "2026년 12월 기준",
    sections: [
      {
        h: "내 기기에 남는 것",
        p: [
          "Solum은 노트, 할 일, 회의, 대화, 기억을 모두 내 컴퓨터 안의 작업 폴더에 보관해요. 백그라운드 서비스(solumd)도 내 컴퓨터 안에서만 동작해요.",
          "기억은 하루의 기록부터 오래 유지되는 맥락까지 일반 Markdown 파일로 차곡차곡 저장해요. 원하면 어떤 편집기로도 직접 열어보고 고칠 수 있고, Obsidian·Notion 노트나 ChatGPT·Claude 대화 내보내기도 가져올 수 있어요.",
          "기억을 검색하는 과정은 내 기기 안에서만 돌고 밖으로 나가지 않아요."
        ]
      },
      {
        h: "AI와 연결되는 방식, 밖으로 나가는 것",
        p: [
          "Solum에 별도 AI 구독료를 낼 필요는 없어요. Claude Code, Codex, 로컬 Ollama 모델 등 원래 쓰던 AI 도구와 계정을 그대로 연결하고, 다른 호환 에이전트도 로컬 MCP 서버로 같은 기억을 읽을 수 있어요.",
          "클라우드 AI 모델에 요청할 때만 그 요청에 필요한 맥락이 내 계정으로 해당 제공사에 전달돼요. 로컬 모델이나 오프라인 검색은 네트워크로 아무것도 보내지 않아요.",
          "앱 안의 기록 화면에서 언제, 어떤 AI 도구로, 무슨 내용이 전달됐는지 전부 직접 확인할 수 있어요. 이 기록도 내 기기에만 남아요."
        ]
      },
      {
        h: "지원 기기와 동기화",
        p: [
          "macOS 데스크톱 베타부터 시작하고, Windows·Linux 데스크톱 빌드와 내 컴퓨터와 페어링하는 iOS·Android 앱이 차례로 이어져요.",
          "내 기기 사이 동기화는 종단간 암호화 방식으로 설계되고 있어요. 내가 이미 쓰는 동기화 폴더나 기기 간 직접 연결을 쓰며, 기본적으로 Solum 클라우드에 내 데이터를 보관하지 않아요."
        ]
      },
      {
        h: "사용 기록과 오류 보고",
        p: [
          "현재 빌드는 사용 기록이나 오류 보고를 전혀 보내지 않아요. 정식 배포 전, 첫 설정 화면에서 사용자가 직접 켜는 선택형 익명 오류 보고를 추가할 예정이에요. 동의하지 않으면 켜지지 않아요."
        ]
      },
      {
        h: "이 웹사이트가 저장하는 것",
        p: [
          "웨이트리스트에 등록하면 이메일 주소, 선택한 기기, 등록 시각, 페이지 언어, 기본 유입 경로와 국가 정보를 저장해요. 어떤 기기를 먼저 기다리시는지 파악하고 출시 소식을 전하는 데만 써요.",
          "기업 문의를 보내면 회사, 이름, 업무용 이메일, 팀 규모, 메시지를 답변을 위해 저장해요.",
          "스팸을 막기 위해 Cloudflare Turnstile을 쓰고, IP 주소를 알아볼 수 없게 바꾼 값으로 짧은 기간 횟수만 확인해요. 글꼴은 이 사이트에서 직접 제공하며, 외부 분석이나 추적 스크립트는 쓰지 않아요.",
          "보낸 내용을 확인하거나 지우고 싶다면 GitHub으로 소유자에게 연락해 주세요."
        ]
      }
    ]
  },
  license: {
    kicker: "라이선스",
    title: "개인 사용은 무료예요",
    lead: "쉽게 풀어 쓴 요약이에요. 실제 기준은 앱과 함께 제공되는 라이선스 원문이에요.",
    rows: [
      [
        "개인",
        "본인의 개인적, 비상업적 사용에는 무료예요."
      ],
      [
        "회사와 단체",
        "직원이나 계약자가 업무에 쓰는 경우를 포함해 별도의 서면 라이선스가 필요해요."
      ],
      [
        "허락 없이 할 수 없는 것",
        "앱을 복사하거나 재배포, 수정, 역공학, 판매, 대여하거나 다른 사람에게 서비스로 제공하는 일이에요."
      ],
      [
        "서드파티 구성 요소",
        "포함된 소프트웨어와 글꼴은 각자의 라이선스를 따라요."
      ],
      [
        "보증",
        "별도 보증 없이 있는 그대로 제공돼요."
      ]
    ],
    contact: "기업 라이선스는 홈의 기업 문의 양식을 쓰거나 GitHub으로 소유자에게 연락해 주세요.",
    formLink: "기업 문의 양식"
  },
  notFound: {
    title: "이 페이지는 기억에 없네요.",
    body: "주소가 바뀌었거나 잘못 찾아왔어요.",
    link: "아는 곳으로 돌아가기"
  },
  pain: {
    title: "무엇이든 아는 AI,",
    title2: "나만 자꾸 잊어요."
  }
};
