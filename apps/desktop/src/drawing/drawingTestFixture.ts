/** What a model has answered to questions such as "How does a battery work?", line by line as it wrote them (issue 954). */
export const DRAWN_ANSWERS: Readonly<Record<string, string>> = {
  battery: `
card 70
area liquid 12,26 76x38 sky "전해액"
box minus 12,24 20x40 gray "음극 (흑연)"
box plus 68,24 20x40 purple "양극"
line sep 50,26 50,64 brown dashed "분리막"
dots 18,34 24,46 18,56 orange "Li⁺"
dots 40,38 52,46 62,54 orange "Li⁺"
dots 74,34 80,48 orange "Li⁺"
arrow 34,46 66,46 orange "이온 이동"
icon lamp lightbulb 50,10 12 yellow "기기"
line minus 22,10 lamp blue
arrow lamp 78,10 plus blue "전자"
dots 30,10 38,10 66,10 blue "e⁻"
text 50,68 black "사용(방전) 중"
`,
  projector: `
card 65
circle r 9,14 5 red "빨강 LED"
circle g 9,32 5 green "초록 LED"
circle b 9,50 5 blue "파랑 LED"
shape chip gray "DLP 칩" M34 47 L48 55 L45 59 L31 51 Z
line r 37,50 red
line g 39,51 green
line b 41,52 blue
dots 35,50 39,52 43,55 black
shape beam yellow "반사된 빛" M37 49 L58 27 L62 37 L43 54 Z
shape lens sky "렌즈" M60 20 Q68 32 60 44 Q52 32 60 20 Z
shape spread yellow M63 29 L91 6 L91 58 L63 35 Z
box screen 91,4 3x56 black "스크린"
text 76,62 gray "2.5 m → 100인치"
`,
  fridge: `
card 80
box fridge 8,6 48x68 gray "냉장고"
area cold 11,9 42x62 sky "차가운 안쪽"
icon food utensils 20,56 11 green "음식"
shape evap blue "증발관" M52 20 L34 20 Q30 24 34 28 L48 28 Q52 32 48 36 L34 36 Q30 40 34 44 L52 44
shape cond red "응축관" M72 58 L72 48 L86 48 Q90 44 86 40 L72 40 Q68 36 72 32 L86 32 Q90 28 86 24 L72 24
circle comp 72,66 7 purple "압축기"
box valve 63,10 8x7 teal "밸브"
line 52,44 60,44 60,66 comp blue "기체 냉매"
arrow comp cond red "뜨거운 기체"
line 72,24 72,13 valve orange "액체 냉매"
arrow valve 58,13 58,20 52,20 blue "차가운 냉매"
arrow 17,40 31,32 orange "안의 열"
arrow 88,36 98,30 orange "밖으로 열"
arrow 88,48 98,52 orange
`,
  glasses: `
card 70
box glass 14,16 72x8 sky "투명 렌즈"
box proj 72,34 14x10 gray "초소형 프로젝터"
circle lens 79,29 3 blue "작은 렌즈"
line 79,34 79,32 green
arrow 79,26 78,17 green "글자 빛"
box in 73,16 10x2 purple "입력 무늬"
line 78,17 70,23 green
line 70,23 62,17 green
line 62,17 54,23 green
line 54,23 46,17 green
line 46,17 38,23 green
box out 30,22 12x2 orange "출력 무늬"
arrow 38,23 36,52 green
arrow 34,23 32,52 green
icon eye eye 33,59 12 brown "눈"
icon tree tree-deciduous 12,6 10 teal "바깥 풍경"
arrow tree 30,54 teal dashed "바깥 빛"
`,
  heart: `
card 90
shape heart pink "심장 근육" M50 24 C62 12 84 20 80 44 C77 62 62 76 54 82 C40 76 22 62 20 44 C16 20 38 12 50 24 Z
shape ra sky "우심방" M27 30 Q36 22 47 30 L47 43 L26 43 Z
shape rv blue "우심실" M26 47 L47 47 L49 72 Q33 63 26 47 Z
shape la orange "좌심방" M53 30 Q64 22 73 30 L74 43 L53 43 Z
shape lv red "좌심실" M53 47 L74 47 Q70 66 55 76 Z
line 50,28 52,78 brown "가운데 벽"
line 31,45 42,45 purple "판막"
line 58,45 69,45 purple
icon body user 8,74 12 gray "온몸"
icon lung cloud 50,7 14 teal "폐"
arrow body 10,30 ra blue "돌아온 피"
arrow 36,38 36,54 blue
arrow rv 44,20 lung blue "폐로"
arrow lung 68,16 la red "산소 가득"
arrow 63,38 63,54 red
arrow lv 88,64 88,84 body red "온몸으로"
`,
  wifi: `
card 65
area waves 14,8 60x48 sky "전파"
icon net earth 7,14 10 green "인터넷"
icon router router 24,36 18 purple "공유기"
line net 7,36 router gray "인터넷선"
shape w1 blue M36 28 Q42 36 36 44
shape w2 blue M42 23 Q51 36 42 49
shape w3 blue M48 18 Q60 36 48 54
icon laptop laptop 82,20 16 black "노트북"
icon phone smartphone 82,50 13 black "휴대폰"
arrow 53,30 laptop blue "받는 데이터"
arrow phone 53,46 orange "보내는 데이터"
dots 58,28 64,26 70,23 blue "1"
dots 70,47 64,46 58,45 orange "0"
icon lock lock 66,36 8 yellow "암호화"
`,
  wing: `
card 70
area air 0,8 100x54 sky
shape wing gray M28 38 C30 28 46 26 74 40 C56 39 40 42 30 42 Q27 41 28 38 Z
text 50,48 gray "날개 단면"
arrow 4,28 28,26 50,20 74,32 96,46 blue "빠른 공기"
arrow 4,48 30,47 55,46 76,48 96,58 teal "느린 공기"
dots 40,18 52,16 64,22 blue
text 30,14 blue "낮은 압력"
dots 36,52 42,55 48,52 54,55 60,52 66,55 purple
text 50,62 purple "높은 압력"
arrow 48,34 48,4 red "양력"
arrow 56,39 56,67 brown "무게"
arrow 28,38 8,38 orange "추력"
arrow 74,40 92,38 black "항력"
`,
  interest: `
card 80
text 4,7 black "10년 뒤 100만원"
icon future banknote 14,18 14 green
text 38,10 gray "금리 2%면"
circle low 49,23 10 yellow "지금 82만원"
text 72,10 gray "금리 5%면"
circle high 83,23 7 orange "지금 61만원"
arrow future low gray
line 4,38 96,38 gray dashed
icon bank landmark 16,58 20 blue "예금·채권"
icon stock chart-line 78,55 22 red "주식"
dots 60,58 51,56 42,59 yellow "₩"
arrow stock 51,50 bank yellow "돈 이동"
arrow 78,66 78,77 red "주가 하락"
`,
  leaf: `
card 80
icon sun sun 10,11 15 yellow "햇빛"
shape chl green M8 47 C8 20 92 20 92 47 C92 76 8 76 8 47 Z
area stroma 15,32 70x32 teal "스트로마"
box t1 20,38 20x5 green "틸라코이드"
box t2 20,45 20x5 green
box t3 20,52 20x5 green
shape rays yellow M16 16 L22 36 L34 36 Z
circle calvin 68,48 10 orange "캘빈 회로"
dots 13,73 19,76 25,73 blue "H₂O"
arrow 19,72 t3 blue "물"
dots 35,9 41,12 47,9 sky "O₂"
arrow t1 41,15 sky "산소"
arrow 42,41 58,43 purple "ATP·NADPH"
arrow 58,55 42,53 gray "ADP·NADP⁺"
dots 82,9 88,12 94,9 gray "CO₂"
arrow 87,15 calvin gray "이산화탄소"
arrow calvin 80,72 brown "당"
dots 76,75 82,76 88,74 brown "⬡"
`,
  silence: `
card 90
shape cup gray "이어컵" M46 6 Q78 4 78 30 Q78 56 46 54 L46 48 Q68 49 68 30 Q68 11 46 12 Z
icon mic mic 73,18 7 purple "마이크"
icon spk speaker 63,30 9 blue "스피커"
icon ear ear 49,30 14 brown "귀"
shape noise red "소음" M96 18 Q93 10 90 18 Q87 26 84 18 Q82 13 79 18
line mic spk purple dashed
shape anti blue "반대 음파" M59 30 Q57 36 55 30 Q54 27 53 30
text 6,66 black "겹치면"
shape w1 red M22 66 Q27 56 32 66 Q37 76 42 66 Q47 56 52 66 Q57 76 62 66
shape w2 blue M22 66 Q27 76 32 66 Q37 56 42 66 Q47 76 52 66 Q57 56 62 66
arrow 66,66 72,66 black
line 76,66 96,66 green "거의 조용"
text 42,84 gray "소음 + 역위상"
`,
  washer: `
card 90
box case 10,4 78x82 gray "본체"
box soap 14,8 20x8 teal "세제함"
box valve 66,8 12x7 blue "급수 밸브"
line 88,11 78,11 blue
line valve soap blue
shape tub gray "바깥 통" M22 26 L70 26 Q76 26 76 32 L76 66 Q76 72 70 72 L22 72 Z
area water 23,57 52x14 sky "물"
shape drum black "드럼" M22 31 L69 31 L69 67 L22 67
dots 30,31 42,31 54,31 30,67 42,67 54,67 69,40 69,58 black
shape door purple "문" M22 31 Q6 49 22 67
shape clothes pink "빨래" M27 64 Q29 52 40 57 Q47 47 55 58 Q65 56 64 65 Z
arrow 36,40 58,48 orange "회전"
circle motor 82,49 5 brown "모터"
line motor 69,49 brown
line 28,16 32,26 teal "세제 물"
line 24,26 18,18 gray "스프링"
line 66,72 74,84 gray "댐퍼"
shape heater red "히터" M46 70 L49 68 L52 70 L55 68 L58 70
circle pump 28,80 4 green "배수 펌프"
line 34,72 pump green
arrow pump 4,80 sky "배수"
`,
  cores: `
card 70
text 25,6 black "CPU"
text 75,6 black "GPU"
box cpu 4,11 42x42 gray
box c1 7,14 17x17 orange "큰 코어"
box c2 26,14 17x17 orange
box c3 7,33 17x17 orange
box c4 26,33 17x17 orange
box gpu 54,11 42x42 gray
box g1 57,14 6x6 green "작은 코어"
box g2 65,14 6x6 green
box g3 73,14 6x6 green
box g4 81,14 6x6 green
box g5 89,14 5x6 green
box g6 57,24 6x6 green
box g7 65,24 6x6 green
box g8 73,24 6x6 green
box g9 81,24 6x6 green
box g10 89,24 5x6 green
box g11 57,34 6x6 green
box g12 65,34 6x6 green
box g13 73,34 6x6 green
box g14 81,34 6x6 green
box g15 89,34 5x6 green
dots 6,62 13,62 20,62 blue
arrow 24,62 15,51 blue "차례로 처리"
dots 60,62 68,62 76,62 84,62 91,62 purple
arrow 76,60 76,46 purple "동시에 처리"
`,
  rocket: `
card 95
box fuel 14,4 26x24 orange "fuel"
box ox 60,4 26x24 sky "liquid oxygen"
circle pf 33,38 5 gray "pump"
circle po 67,38 5 gray "pump"
shape chamber red "combustion chamber" M40 44 L60 44 Q64 54 53 63 L47 63 Q36 54 40 44 Z
shape nozzle gray "nozzle" M47 63 L53 63 Q56 76 68 86 L32 86 Q44 76 47 63 Z
arrow fuel pf orange
arrow pf 33,48 chamber orange
arrow ox po sky
arrow po 67,48 chamber sky
icon fire flame 50,53 10 yellow
arrow 50,60 50,93 red "hot gas"
arrow 43,78 37,94 red
arrow 57,78 63,94 red
text 50,63 "throat"
arrow 82,72 82,48 purple "thrust"
`,
  password: `
card 70
icon pw key 10,16 12 orange "비밀번호"
icon salt sparkles 10,46 10 purple "솔트"
icon mix cog 40,30 18 gray "느린 해시"
arrow pw mix orange "입력"
arrow salt mix purple "섞기"
icon db database 80,30 22 blue "서버"
arrow mix db green "해시값"
dots 74,50 80,50 86,50 green "#"
dots 74,56 80,56 86,56 purple "s"
text 80,65 black "원문은 저장 안 함"
text 40,50 gray "되돌리기 어려움"
`,
  solar: `
card 70
icon sun sun 12,13 16 yellow "햇빛"
shape ray1 yellow M21 17 L36 27
shape ray2 yellow M23 11 L48 26
box glass 24,27 44x4 sky "유리"
box n 24,31 44x11 blue "n층"
box p 24,42 44x17 red "p층"
line 24,42 68,42 purple "전기장"
dots 32,35 43,37 55,35 blue "−"
dots 34,51 47,53 59,50 red "+"
arrow 43,47 43,38 blue
arrow 55,38 55,48 red
icon lamp lightbulb 87,44 14 yellow "전구"
arrow n 78,36 lamp blue "전자 흐름"
arrow lamp 87,64 46,64 p blue
`,
}
