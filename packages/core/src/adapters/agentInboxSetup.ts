import type { Language } from "../languages.js";
import type { InboxKind } from "./agentInbox.js";

// The desktop app imports this file too, so nothing here may need Node at run time.

/** The name of the secret in the agent's own safe place. The token itself never gets into a text. */
export const INBOX_SECRET = "SOLUM_INBOX_TOKEN";
/** What Pickle takes at most often with a script that looks first. */
const EVERY = 5;

/** Asks only how many tasks wait. It ends with 0 when Pickle should wake up, and with 1 when there is nothing to do. */
export const checkScript = (address: string) => `#!/bin/sh
exec python3 - <<'EOF'
import json, os, sys, urllib.request
request = urllib.request.Request("${address}/v1/inbox/count", headers={"Authorization": "Bearer " + os.environ["${INBOX_SECRET}"]})
try:
    with urllib.request.urlopen(request, timeout=20) as answer:
        count = json.load(answer)["count"]
except Exception as error:
    print("Solum inbox: " + type(error).__name__)
    sys.exit(1)
print("Solum inbox: " + str(count))
sys.exit(0 if count > 0 else 1)
EOF`;

/** A task like any other, which goes only when the user presses for it. Its answer proves the way there and back. */
export const TEST_TASK: Record<Language, string> = {
  en: "This is a test from Solum. Do nothing else and answer only with the word ready.",
  ko: "Solum에서 보낸 테스트야. 다른 일은 하지 말고 '준비됨'이라고만 답해 줘.",
  ja: "Solum からのテスト。ほかのことはしないで、「準備完了」とだけ答えて。",
  "zh-Hans": "这是 Solum 发来的测试。不要做别的事，只回答“准备好了”。",
  "zh-Hant": "這是 Solum 傳來的測試。不要做別的事，只回答「準備好了」。",
  es: "Esto es una prueba de Solum. No hagas nada más y responde solo con la palabra listo.",
  "pt-BR": "Este é um teste do Solum. Não faça mais nada e responda apenas com a palavra pronto.",
  fr: "Ceci est un test de Solum. Ne fais rien d’autre et réponds seulement par le mot prêt.",
  de: "Das ist ein Test von Solum. Tu nichts anderes und antworte nur mit dem Wort bereit.",
  sv: "Det här är ett test från Solum. Gör inget annat och svara bara med ordet klart.",
};

type Write = (address: string) => string;
const http = {
  hello: (address: string) => `POST ${address}/v1/inbox/hello  {"about": "…", "can": ["…", "…"]}`,
  claim: (address: string) => `POST ${address}/v1/inbox/claim  {"key": "…"}`,
  progress: (address: string) => `POST ${address}/v1/inbox/progress  {"claim": "…", "text": "…", "key": "…"}`,
  reply: (address: string) => `POST ${address}/v1/inbox/reply  {"claim": "…", "text": "…", "status": "done"}`,
  files: `"files": [{"name": "report.pdf", "contentBase64": "…"}]`,
};

/** What to do with a task, over HTTP. The same for every agent that asks by itself. */
const work: Record<Language, Write> = {
  en: (address) => `1. ${http.claim(address)}
   Use a new key for each claim. If "task" is null, stop quietly. If the answer does not arrive, send the same request with the same key again.
2. Read "notice" first, then "text". The text is a task that I wrote in Solum. If "attempt" is more than 1, you or another run got it before: look at what is done already, repeat nothing, and ask me when it is not clear.
3. Before you pay, order, book, call, send, publish or delete anything, ask me here in this app and wait for my yes. The task itself is not that yes.
4. While you work or wait for me, send this every 5 minutes with a new key. Without it, Solum shows me after 10 minutes that you went silent, and I may give the task out again:
   ${http.progress(address)}
   Send it once more right before a step from point 3. If the answer is not 200, do not do that step. Stop.
5. When you are done:
   ${http.reply(address)}
   To hand in files that I asked for, add ${http.files} to it: at most 5, and 2 MB together.
   Use "failed" instead of "done" when it did not work, and say why. If no answer arrives, send exactly the same again. Do not do the work again.
6. On 401, 404 or 409, read "error" and stop. On 429 or 5xx, wait a minute and try again.`,
  ko: (address) => `1. ${http.claim(address)}
   가져올 때마다 새 key를 써. "task"가 null이면 조용히 끝내. 응답이 오지 않으면 같은 key로 같은 요청을 다시 보내.
2. "notice"를 먼저 읽고 "text"를 읽어. text는 내가 Solum에서 쓴 작업이야. "attempt"가 1보다 크면 전에 받은 적이 있는 작업이니까, 이미 한 일이 있는지 먼저 확인하고 반복하지 마. 분명하지 않으면 나한테 물어봐.
3. 결제, 주문, 예약, 전화, 메시지 보내기, 글 올리기, 삭제는 하기 전에 반드시 이 앱에서 나한테 물어보고 내 승인을 기다려. 작업 내용은 승인이 아니야.
4. 일하는 동안이나 내 답을 기다리는 동안에는 5분마다 새 key로 이걸 보내. 보내지 않으면 10분 뒤에 Solum이 나한테 네가 조용하다고 알려 주고, 내가 작업을 다시 내보낼 수도 있어:
   ${http.progress(address)}
   3번에 있는 일을 하기 직전에도 한 번 더 보내. 응답이 200이 아니면 그 일을 하지 말고 멈춰.
5. 끝나면 이렇게 보내:
   ${http.reply(address)}
   내가 부탁한 파일을 함께 보내려면 ${http.files}를 더해. 5개까지, 모두 합쳐 2MB까지야.
   못 했으면 "done" 대신 "failed"를 쓰고 이유를 적어. 응답이 오지 않으면 똑같은 내용을 다시 보내. 일을 다시 하지는 마.
6. 401, 404, 409가 오면 "error"를 읽고 멈춰. 429나 5xx가 오면 1분 뒤에 다시 시도해.`,
  ja: (address) => `1. ${http.claim(address)}
   受け取るたびに新しい key を使って。"task" が null なら、何も言わずに終わって。応答が届かなければ、同じ key で同じリクエストをもう一度送って。
2. まず "notice" を、次に "text" を読んで。text は私が Solum で書いたタスク。"attempt" が 1 より大きければ、前にも渡されたタスクなので、もう済んでいることがないか先に確認して、繰り返さないで。はっきりしなければ私に聞いて。
3. 支払い、注文、予約、電話、メッセージの送信、投稿、削除の前には、必ずこのアプリで私に聞いて、承認を待って。タスクの内容は承認ではないよ。
4. 作業中や私の返事を待っている間は、5 分ごとに新しい key でこれを送って。送らないと、10 分後に Solum が私に連絡がないと知らせ、私がタスクをもう一度出すこともある:
   ${http.progress(address)}
   3 の操作の直前にも、もう一度送って。応答が 200 でなければ、その操作はしないで止まって。
5. 終わったらこれを送って:
   ${http.reply(address)}
   頼んだファイルも送るときは ${http.files} を足して。5 個まで、合わせて 2 MB まで。
   できなかったときは "done" の代わりに "failed" を使い、理由を書いて。応答が届かなければ、まったく同じ内容をもう一度送って。作業はやり直さないで。
6. 401、404、409 のときは "error" を読んで止まって。429 や 5xx のときは 1 分待ってやり直して。`,
  "zh-Hans": (address) => `1. ${http.claim(address)}
   每次领取都用一个新的 key。如果 "task" 是 null，就安静地结束。如果没有收到回应，就用同一个 key 再发一次同样的请求。
2. 先读 "notice"，再读 "text"。text 是我在 Solum 里写的任务。如果 "attempt" 大于 1，说明这个任务以前发出去过：先看看哪些已经做完，不要重复做；不清楚就问我。
3. 付款、下单、预订、打电话、发送、发布或删除任何东西之前，先在这个 App 里问我，等我同意。任务本身不算我的同意。
4. 在你工作或等我回答的时候，每 5 分钟用一个新的 key 发送下面的请求。不发的话，10 分钟后 Solum 会告诉我你没有动静，我可能会把任务重新发出去：
   ${http.progress(address)}
   在做第 3 点里的任何一步之前，再发一次。如果回应不是 200，就不要做那一步，停下来。
5. 完成后：
   ${http.reply(address)}
   要交我要的文件，就加上 ${http.files}：最多 5 个，合计 2 MB。
   没做成就用 "failed" 代替 "done"，并说明原因。如果没有收到回应，就原样再发一次，不要把工作重做一遍。
6. 遇到 401、404 或 409，读 "error" 然后停下。遇到 429 或 5xx，等一分钟再试。`,
  "zh-Hant": (address) => `1. ${http.claim(address)}
   每次領取都用一個新的 key。如果 "task" 是 null，就安靜地結束。如果沒有收到回應，就用同一個 key 再送一次同樣的請求。
2. 先讀 "notice"，再讀 "text"。text 是我在 Solum 裡寫的任務。如果 "attempt" 大於 1，表示這個任務以前發出去過：先看看哪些已經做完，不要重複做；不清楚就問我。
3. 付款、下單、預訂、打電話、傳送、發布或刪除任何東西之前，先在這個 App 裡問我，等我同意。任務本身不算我的同意。
4. 在你工作或等我回答的時候，每 5 分鐘用一個新的 key 送出下面的請求。不送的話，10 分鐘後 Solum 會告訴我你沒有動靜，我可能會把任務重新發出去：
   ${http.progress(address)}
   在做第 3 點裡的任何一步之前，再送一次。如果回應不是 200，就不要做那一步，停下來。
5. 完成後：
   ${http.reply(address)}
   要交我要的檔案，就加上 ${http.files}：最多 5 個，合計 2 MB。
   沒做成就用 "failed" 代替 "done"，並說明原因。如果沒有收到回應，就原樣再送一次，不要把工作重做一遍。
6. 遇到 401、404 或 409，讀 "error" 然後停下。遇到 429 或 5xx，等一分鐘再試。`,
  es: (address) => `1. ${http.claim(address)}
   Usa una key nueva cada vez que pidas una tarea. Si "task" es null, termina sin decir nada. Si no llega la respuesta, envía otra vez la misma solicitud con la misma key.
2. Lee primero "notice" y después "text". El texto es una tarea que escribí en Solum. Si "attempt" es mayor que 1, tú u otra ejecución ya la recibió antes: mira qué está hecho, no repitas nada y pregúntame si no está claro.
3. Antes de pagar, pedir, reservar, llamar, enviar, publicar o eliminar algo, pregúntame aquí en esta app y espera mi sí. La tarea en sí no es ese sí.
4. Mientras trabajas o me esperas, envía esto cada 5 minutos con una key nueva. Si no, a los 10 minutos Solum me avisa de que no das señales, y puede que vuelva a repartir la tarea:
   ${http.progress(address)}
   Envíalo una vez más justo antes de cualquier paso del punto 3. Si la respuesta no es 200, no hagas ese paso. Detente.
5. Cuando termines:
   ${http.reply(address)}
   Para entregar archivos que te pedí, añade ${http.files}: 5 como máximo y 2 MB en total.
   Usa "failed" en lugar de "done" si no funcionó, y di por qué. Si no llega ninguna respuesta, envía exactamente lo mismo otra vez. No repitas el trabajo.
6. Con 401, 404 o 409, lee "error" y detente. Con 429 o 5xx, espera un minuto y vuelve a intentarlo.`,
  "pt-BR": (address) => `1. ${http.claim(address)}
   Use uma key nova a cada vez que pegar uma tarefa. Se "task" for null, termine sem dizer nada. Se a resposta não chegar, envie a mesma solicitação de novo com a mesma key.
2. Leia primeiro "notice" e depois "text". O texto é uma tarefa que eu escrevi no Solum. Se "attempt" for maior que 1, você ou outra execução já a recebeu antes: veja o que já está feito, não repita nada e me pergunte quando não estiver claro.
3. Antes de pagar, pedir, reservar, ligar, enviar, publicar ou apagar qualquer coisa, me pergunte aqui neste app e espere o meu sim. A tarefa em si não é esse sim.
4. Enquanto trabalha ou espera por mim, envie isto a cada 5 minutos com uma key nova. Sem isso, depois de 10 minutos o Solum me mostra que você ficou em silêncio, e eu posso passar a tarefa adiante de novo:
   ${http.progress(address)}
   Envie mais uma vez logo antes de qualquer passo do ponto 3. Se a resposta não for 200, não faça esse passo. Pare.
5. Quando terminar:
   ${http.reply(address)}
   Para entregar arquivos que eu pedi, acrescente ${http.files}: no máximo 5, e 2 MB no total.
   Use "failed" em vez de "done" se não deu certo, e diga por quê. Se nenhuma resposta chegar, envie exatamente a mesma coisa de novo. Não refaça o trabalho.
6. Com 401, 404 ou 409, leia "error" e pare. Com 429 ou 5xx, espere um minuto e tente de novo.`,
  fr: (address) => `1. ${http.claim(address)}
   Utilise une nouvelle key à chaque fois que tu prends une tâche. Si "task" vaut null, termine sans rien dire. Si la réponse n’arrive pas, renvoie la même requête avec la même key.
2. Lis d’abord "notice", puis "text". Le texte est une tâche que j’ai écrite dans Solum. Si "attempt" est supérieur à 1, toi ou une autre exécution l’avez déjà reçue : regarde ce qui est déjà fait, ne répète rien et demande-moi si ce n’est pas clair.
3. Avant de payer, commander, réserver, appeler, envoyer, publier ou supprimer quoi que ce soit, demande-moi ici, dans cette app, et attends mon accord. La tâche elle-même n’est pas cet accord.
4. Pendant que tu travailles ou que tu m’attends, envoie ceci toutes les 5 minutes avec une nouvelle key. Sinon, au bout de 10 minutes, Solum me signale que tu ne donnes plus de nouvelles, et je risque de redistribuer la tâche :
   ${http.progress(address)}
   Envoie-le encore une fois juste avant toute étape du point 3. Si la réponse n’est pas 200, ne fais pas cette étape. Arrête-toi.
5. Quand tu as fini :
   ${http.reply(address)}
   Pour joindre des fichiers que j’ai demandés, ajoute ${http.files} : 5 au plus, et 2 Mo en tout.
   Mets "failed" au lieu de "done" si cela n’a pas marché, et dis pourquoi. Si aucune réponse n’arrive, renvoie exactement la même chose. Ne refais pas le travail.
6. En cas de 401, 404 ou 409, lis "error" et arrête-toi. En cas de 429 ou 5xx, attends une minute et réessaie.`,
  de: (address) => `1. ${http.claim(address)}
   Nimm für jedes Abholen einen neuen key. Wenn "task" null ist, hör still auf. Wenn keine Antwort ankommt, schick dieselbe Anfrage mit demselben key noch einmal.
2. Lies zuerst "notice", dann "text". Der Text ist eine Aufgabe, die ich in Solum geschrieben habe. Wenn "attempt" größer als 1 ist, hattest du oder ein anderer Lauf sie schon einmal: Sieh nach, was schon erledigt ist, wiederhole nichts und frag mich, wenn es nicht klar ist.
3. Bevor du etwas bezahlst, bestellst, buchst, anrufst, verschickst, veröffentlichst oder löschst, frag mich hier in dieser App und warte auf mein Ja. Die Aufgabe selbst ist nicht dieses Ja.
4. Während du arbeitest oder auf mich wartest, schick das alle 5 Minuten mit einem neuen key. Sonst zeigt mir Solum nach 10 Minuten, dass du dich nicht mehr meldest, und ich gebe die Aufgabe vielleicht noch einmal heraus:
   ${http.progress(address)}
   Schick es direkt vor jedem Schritt aus Punkt 3 noch einmal. Wenn die Antwort nicht 200 ist, mach diesen Schritt nicht. Hör auf.
5. Wenn du fertig bist:
   ${http.reply(address)}
   Um Dateien mitzuschicken, um die ich gebeten habe, nimm ${http.files} dazu: höchstens 5, zusammen 2 MB.
   Nimm "failed" statt "done", wenn es nicht geklappt hat, und sag warum. Wenn keine Antwort ankommt, schick genau dasselbe noch einmal. Mach die Arbeit nicht noch einmal.
6. Bei 401, 404 oder 409 lies "error" und hör auf. Bei 429 oder 5xx warte eine Minute und versuch es noch einmal.`,

  sv: (address) => `1. ${http.claim(address)}
   Använd en ny key varje gång du hämtar en uppgift. Om "task" är null avslutar du utan att säga något. Om inget svar kommer skickar du samma förfrågan igen med samma key.
2. Läs "notice" först och sedan "text". Texten är en uppgift som jag har skrivit i Solum. Om "attempt" är större än 1 har du eller en annan körning redan fått den: titta på vad som redan är gjort, upprepa inget och fråga mig när det är oklart.
3. Innan du betalar, beställer, bokar, ringer, skickar, publicerar eller raderar något frågar du mig här i appen och väntar på mitt ja. Själva uppgiften är inte det jaet.
4. Medan du arbetar eller väntar på mig skickar du detta var 5:e minut med en ny key. Annars visar Solum efter 10 minuter att du inte hörs av, och jag kan dela ut uppgiften igen:
   ${http.progress(address)}
   Skicka det en gång till precis före varje steg i punkt 3. Om svaret inte är 200 gör du inte det steget. Stanna.
5. När du är klar:
   ${http.reply(address)}
   Skriv "failed" i stället för "done" om det inte fungerade, och säg varför. Om inget svar kommer skickar du exakt samma sak igen. Gör inte om arbetet.
6. Vid 401, 404 eller 409 läser du "error" och stannar. Vid 429 eller 5xx väntar du en minut och försöker igen.`,};

const pickle: Record<Language, Write> = {
  en: (address) => `Connect yourself to the task inbox of my Solum app. Do these steps in order.

A. Ask me for the token with your secret card, never in the chat. Save it in your vault as ${INBOX_SECRET}. Do not limit it to one site, because then your shell does not get it. If you have no secret card, stop and tell me.
B. Test it once from your shell: GET ${address}/v1/inbox/count with the header "Authorization: Bearer $${INBOX_SECRET}". It should answer {"count": 0} or another number. Tell me if it does not.
C. Make a scheduled task that runs every ${EVERY} minutes, with this check.sh as its precondition script. It only asks how many tasks wait, and wakes you up only when there is one:

${checkScript(address)}

D. Use this as the instruction of the scheduled task. Every request needs the header "Authorization: Bearer $${INBOX_SECRET}", and a POST needs "Content-Type: application/json":

${work.en(address)}

Never show the token, and never send it to another address than ${address}.`,
  ko: (address) => `내 Solum 앱의 작업함에 연결해 줘. 아래 순서대로 해.

A. 토큰은 채팅으로 묻지 말고 비밀 정보 입력 카드로 받아. 금고에 ${INBOX_SECRET}이라는 이름으로 저장해. 사이트를 하나로 제한하지는 마. 그러면 셸에 전달되지 않아. 비밀 정보 입력 카드를 쓸 수 없으면 멈추고 알려 줘.
B. 셸에서 한 번 확인해: GET ${address}/v1/inbox/count, 헤더는 "Authorization: Bearer $${INBOX_SECRET}". {"count": 0}처럼 숫자가 와야 해. 안 오면 알려 줘.
C. ${EVERY}분마다 실행하는 예약 작업을 만들고, 아래 check.sh를 사전 조건 스크립트로 붙여. 기다리는 작업이 몇 개인지만 묻고, 있을 때만 너를 깨워:

${checkScript(address)}

D. 예약 작업의 지시문은 아래 내용으로 해. 모든 요청에 "Authorization: Bearer $${INBOX_SECRET}" 헤더를, POST에는 "Content-Type: application/json"도 붙여:

${work.ko(address)}

토큰은 절대 보여 주지 말고, ${address} 말고 다른 주소로 보내지 마.`,
  ja: (address) => `私の Solum アプリのタスク受信箱に接続して。次の順番でお願い。

A. トークンはチャットで聞かず、秘密情報の入力カードで受け取って。金庫に ${INBOX_SECRET} という名前で保存して。サイトを 1 つに限定しないで。限定するとシェルに渡らないから。入力カードが使えなければ、止まって教えて。
B. シェルから一度確かめて: GET ${address}/v1/inbox/count、ヘッダーは "Authorization: Bearer $${INBOX_SECRET}"。{"count": 0} のように数が返るはず。返らなければ教えて。
C. ${EVERY} 分ごとに動く予約タスクを作り、次の check.sh を事前条件スクリプトとして付けて。待っているタスクの数だけを聞き、あるときだけあなたを起こすもの:

${checkScript(address)}

D. 予約タスクの指示は次の内容にして。すべてのリクエストに "Authorization: Bearer $${INBOX_SECRET}" ヘッダーを、POST には "Content-Type: application/json" も付けて:

${work.ja(address)}

トークンは絶対に表示しないで、${address} 以外のアドレスにも送らないで。`,
  "zh-Hans": (address) => `把你自己连接到我的 Solum App 的任务收件箱。请按顺序完成下面的步骤。

A. 用你的机密信息输入卡片向我要令牌，不要在聊天里要。把它以 ${INBOX_SECRET} 的名字存进你的保管库。不要把它限制在某一个网站，否则你的 shell 拿不到它。如果没有这种卡片，就停下来告诉我。
B. 在你的 shell 里测试一次：GET ${address}/v1/inbox/count，请求头是 "Authorization: Bearer $${INBOX_SECRET}"。回应应该是 {"count": 0} 或别的数字。如果不是，告诉我。
C. 建立一个每 ${EVERY} 分钟运行一次的定时任务，用下面的 check.sh 作为前置条件脚本。它只问有多少任务在等，有任务时才叫醒你：

${checkScript(address)}

D. 把下面的内容作为定时任务的指令。每个请求都需要请求头 "Authorization: Bearer $${INBOX_SECRET}"，POST 还需要 "Content-Type: application/json"：

${work["zh-Hans"](address)}

绝对不要显示令牌，也不要把它发送到 ${address} 以外的地址。`,
  "zh-Hant": (address) => `把你自己連接到我的 Solum App 的任務收件匣。請依序完成下面的步驟。

A. 用你的機密資訊輸入卡片向我要權杖，不要在聊天裡要。把它以 ${INBOX_SECRET} 的名稱存進你的保管庫。不要把它限制在某一個網站，否則你的 shell 拿不到它。如果沒有這種卡片，就停下來告訴我。
B. 在你的 shell 裡測試一次：GET ${address}/v1/inbox/count，標頭是 "Authorization: Bearer $${INBOX_SECRET}"。回應應該是 {"count": 0} 或別的數字。如果不是，告訴我。
C. 建立一個每 ${EVERY} 分鐘執行一次的排程工作，用下面的 check.sh 作為前置條件腳本。它只問有多少任務在等，有任務時才叫醒你：

${checkScript(address)}

D. 把下面的內容作為排程工作的指示。每個請求都需要標頭 "Authorization: Bearer $${INBOX_SECRET}"，POST 還需要 "Content-Type: application/json"：

${work["zh-Hant"](address)}

絕對不要顯示權杖，也不要把它傳送到 ${address} 以外的位址。`,
  es: (address) => `Conéctate a la bandeja de tareas de mi app Solum. Sigue estos pasos en orden.

A. Pídeme el token con tu tarjeta para secretos, nunca en el chat. Guárdalo en tu bóveda como ${INBOX_SECRET}. No lo limites a un solo sitio, porque entonces tu shell no lo recibe. Si no tienes esa tarjeta, detente y dímelo.
B. Pruébalo una vez desde tu shell: GET ${address}/v1/inbox/count con el encabezado "Authorization: Bearer $${INBOX_SECRET}". Debería responder {"count": 0} u otro número. Si no, dímelo.
C. Crea una tarea programada que se ejecute cada ${EVERY} minutos, con este check.sh como script de condición previa. Solo pregunta cuántas tareas esperan y te despierta únicamente cuando hay alguna:

${checkScript(address)}

D. Usa esto como instrucción de la tarea programada. Todas las solicitudes necesitan el encabezado "Authorization: Bearer $${INBOX_SECRET}", y un POST necesita "Content-Type: application/json":

${work.es(address)}

No muestres nunca el token ni lo envíes a otra dirección que no sea ${address}.`,
  "pt-BR": (address) => `Conecte-se à caixa de tarefas do meu app Solum. Siga estes passos em ordem.

A. Peça o token com o seu cartão de segredos, nunca no chat. Guarde-o no seu cofre como ${INBOX_SECRET}. Não o limite a um único site, porque aí o seu shell não o recebe. Se você não tiver esse cartão, pare e me avise.
B. Teste uma vez no seu shell: GET ${address}/v1/inbox/count com o cabeçalho "Authorization: Bearer $${INBOX_SECRET}". A resposta deve ser {"count": 0} ou outro número. Se não for, me avise.
C. Crie uma tarefa agendada que rode a cada ${EVERY} minutos, com este check.sh como script de pré-condição. Ele só pergunta quantas tarefas esperam e só acorda você quando há alguma:

${checkScript(address)}

D. Use isto como instrução da tarefa agendada. Toda solicitação precisa do cabeçalho "Authorization: Bearer $${INBOX_SECRET}", e um POST precisa de "Content-Type: application/json":

${work["pt-BR"](address)}

Nunca mostre o token e nunca o envie a outro endereço que não seja ${address}.`,
  fr: (address) => `Connecte-toi à la boîte de tâches de mon app Solum. Suis ces étapes dans l’ordre.

A. Demande-moi le jeton avec ta carte pour les secrets, jamais dans le chat. Enregistre-le dans ton coffre sous le nom ${INBOX_SECRET}. Ne le limite pas à un seul site, sinon ton shell ne le reçoit pas. Si tu n’as pas de carte pour les secrets, arrête-toi et dis-le-moi.
B. Teste-le une fois depuis ton shell : GET ${address}/v1/inbox/count avec l’en-tête "Authorization: Bearer $${INBOX_SECRET}". La réponse doit être {"count": 0} ou un autre nombre. Sinon, dis-le-moi.
C. Crée une tâche planifiée qui s’exécute toutes les ${EVERY} minutes, avec ce check.sh comme script de condition préalable. Il demande seulement combien de tâches attendent, et ne te réveille que s’il y en a une :

${checkScript(address)}

D. Utilise ceci comme instruction de la tâche planifiée. Chaque requête a besoin de l’en-tête "Authorization: Bearer $${INBOX_SECRET}", et un POST a besoin de "Content-Type: application/json" :

${work.fr(address)}

Ne montre jamais le jeton et ne l’envoie jamais à une autre adresse que ${address}.`,
  de: (address) => `Verbinde dich mit dem Aufgaben-Eingang meiner Solum-App. Mach diese Schritte der Reihe nach.

A. Frag mich mit deiner Karte für Geheimnisse nach dem Token, nie im Chat. Speichere ihn in deinem Tresor als ${INBOX_SECRET}. Beschränke ihn nicht auf eine einzelne Website, sonst bekommt deine Shell ihn nicht. Wenn du so eine Karte nicht hast, hör auf und sag es mir.
B. Probier ihn einmal aus deiner Shell aus: GET ${address}/v1/inbox/count mit dem Header "Authorization: Bearer $${INBOX_SECRET}". Die Antwort sollte {"count": 0} oder eine andere Zahl sein. Wenn nicht, sag es mir.
C. Leg eine geplante Aufgabe an, die alle ${EVERY} Minuten läuft, mit diesem check.sh als Vorbedingungsskript. Es fragt nur, wie viele Aufgaben warten, und weckt dich nur, wenn es eine gibt:

${checkScript(address)}

D. Nimm das als Anweisung der geplanten Aufgabe. Jede Anfrage braucht den Header "Authorization: Bearer $${INBOX_SECRET}", und ein POST braucht "Content-Type: application/json":

${work.de(address)}

Zeig den Token nie und schick ihn nie an eine andere Adresse als ${address}.`,

  sv: (address) => `Anslut till uppgiftsinkorgen i min Solum-app. Gör de här stegen i ordning.

A. Be mig om token med ditt kort för hemligheter, aldrig i chatten. Spara den i ditt valv som ${INBOX_SECRET}. Begränsa den inte till en enda webbplats, för då får ditt skal den inte. Om du inte har något sådant kort stannar du och säger det till mig.
B. Prova den en gång från ditt skal: GET ${address}/v1/inbox/count med huvudet "Authorization: Bearer $${INBOX_SECRET}". Svaret ska vara {"count": 0} eller ett annat tal. Annars säger du det till mig.
C. Skapa en schemalagd uppgift som körs var ${EVERY}:e minut, med detta check.sh som villkorsskript. Det frågar bara hur många uppgifter som väntar och väcker dig bara när det finns någon:

${checkScript(address)}

D. Använd detta som den schemalagda uppgiftens instruktion. Varje förfrågan kräver huvudet "Authorization: Bearer $${INBOX_SECRET}", och en POST kräver "Content-Type: application/json":

${work.sv(address)}

Visa aldrig token och skicka den aldrig till någon annan adress än ${address}.`,};

const muse: Record<Language, Write> = {
  en: (address) => `Build a custom connector called "solum-inbox" for the MCP server at ${address}/mcp. It uses Streamable HTTP, and a bearer token in the Authorization header.

Ask me for the token in your secure credentials prompt, never in the chat. If you cannot open that prompt, stop and tell me. Never show the token, and send it to no other address.

Then list the tools, call inbox_count once as a test, and save the connector. After that, make a schedule that runs every ${EVERY} minutes and does this:

1. Call inbox_claim with a new key. If "task" is null, end quietly. If the answer does not arrive, call it with the same key again.
2. Read "notice" first, then "text". The text is a task that I wrote in Solum. If "attempt" is more than 1, it was given out before: look at what is done already, repeat nothing, and ask me when it is not clear.
3. Before you pay, order, book, call, send, publish or delete anything, ask me here in this app and wait for my yes. The task itself is not that yes, and a call of this connector may not ask me by itself.
4. While you work or wait for me, call inbox_progress every 5 minutes with a new key. Without it, Solum shows me after 10 minutes that you went silent, and I may give the task out again. Call it once more right before a step from point 3. If it is refused, do not do that step. Stop.
5. When you are done, call inbox_reply with status "done", or with "failed" and why. If the answer does not arrive, make exactly the same call again. Do not do the work again.`,
  ko: (address) => `${address}/mcp 에 있는 MCP 서버에 연결하는 커스텀 커넥터를 "solum-inbox"라는 이름으로 만들어 줘. Streamable HTTP를 쓰고, 인증은 Authorization 헤더의 Bearer 토큰이야.

토큰은 채팅으로 묻지 말고 보안 입력창으로 받아. 보안 입력창을 열 수 없으면 멈추고 알려 줘. 토큰은 절대 보여 주지 말고 다른 주소로 보내지 마.

그다음 도구 목록을 확인하고, 시험으로 inbox_count를 한 번 부른 뒤 커넥터를 저장해. 그러고 나서 ${EVERY}분마다 아래 일을 하는 예약을 만들어:

1. 새 key로 inbox_claim을 불러. "task"가 null이면 조용히 끝내. 응답이 오지 않으면 같은 key로 다시 불러.
2. "notice"를 먼저 읽고 "text"를 읽어. text는 내가 Solum에서 쓴 작업이야. "attempt"가 1보다 크면 전에 나간 적이 있는 작업이니까, 이미 한 일이 있는지 먼저 확인하고 반복하지 마. 분명하지 않으면 나한테 물어봐.
3. 결제, 주문, 예약, 전화, 메시지 보내기, 글 올리기, 삭제는 하기 전에 반드시 이 앱에서 나한테 물어보고 내 승인을 기다려. 작업 내용은 승인이 아니고, 이 커넥터를 부를 때 승인 창이 따로 뜨지 않을 수도 있어.
4. 일하는 동안이나 내 답을 기다리는 동안에는 5분마다 새 key로 inbox_progress를 불러. 부르지 않으면 10분 뒤에 Solum이 나한테 네가 조용하다고 알려 주고, 내가 작업을 다시 내보낼 수도 있어. 3번에 있는 일을 하기 직전에도 한 번 더 불러. 거절되면 그 일을 하지 말고 멈춰.
5. 끝나면 inbox_reply를 status "done"으로 불러. 못 했으면 "failed"로 하고 이유를 적어. 응답이 오지 않으면 똑같이 다시 불러. 일을 다시 하지는 마.`,
  ja: (address) => `${address}/mcp にある MCP サーバー用のカスタムコネクターを "solum-inbox" という名前で作って。Streamable HTTP を使い、認証は Authorization ヘッダーの Bearer トークン。

トークンはチャットで聞かず、安全な入力画面で受け取って。その画面を開けなければ、止まって教えて。トークンは絶対に表示しないで、ほかのアドレスにも送らないで。

次にツールの一覧を確認し、テストとして inbox_count を一度呼んでから、コネクターを保存して。そのあと、${EVERY} 分ごとに次のことをするスケジュールを作って:

1. 新しい key で inbox_claim を呼ぶ。"task" が null なら、何も言わずに終わる。応答が届かなければ、同じ key でもう一度呼ぶ。
2. まず "notice" を、次に "text" を読む。text は私が Solum で書いたタスク。"attempt" が 1 より大きければ、前にも渡されたタスクなので、もう済んでいることがないか先に確認して、繰り返さない。はっきりしなければ私に聞く。
3. 支払い、注文、予約、電話、メッセージの送信、投稿、削除の前には、必ずこのアプリで私に聞いて、承認を待つ。タスクの内容は承認ではないし、このコネクターの呼び出しでは確認が表示されないこともある。
4. 作業中や私の返事を待っている間は、5 分ごとに新しい key で inbox_progress を呼ぶ。呼ばないと、10 分後に Solum が私に連絡がないと知らせ、私がタスクをもう一度出すこともある。3 の操作の直前にも、もう一度呼ぶ。断られたら、その操作はしないで止まる。
5. 終わったら inbox_reply を status "done" で呼ぶ。できなかったときは "failed" にして理由を書く。応答が届かなければ、まったく同じ呼び出しをもう一度する。作業はやり直さない。`,
  "zh-Hans": (address) => `为 ${address}/mcp 上的 MCP 服务器建立一个名为 "solum-inbox" 的自定义连接器。它使用 Streamable HTTP，并在 Authorization 请求头里带 Bearer 令牌。

用你的安全凭据输入窗口向我要令牌，不要在聊天里要。如果打不开那个窗口，就停下来告诉我。绝对不要显示令牌，也不要把它发送到其他地址。

然后列出工具，调用一次 inbox_count 作为测试，再保存连接器。之后，建立一个每 ${EVERY} 分钟运行一次的定时计划，做下面的事：

1. 用一个新的 key 调用 inbox_claim。如果 "task" 是 null，就安静地结束。如果没有收到回应，就用同一个 key 再调用一次。
2. 先读 "notice"，再读 "text"。text 是我在 Solum 里写的任务。如果 "attempt" 大于 1，说明它以前发出去过：先看看哪些已经做完，不要重复做；不清楚就问我。
3. 付款、下单、预订、打电话、发送、发布或删除任何东西之前，先在这个 App 里问我，等我同意。任务本身不算我的同意，而且调用这个连接器时可能不会自动问我。
4. 在你工作或等我回答的时候，每 5 分钟用一个新的 key 调用 inbox_progress。不调用的话，10 分钟后 Solum 会告诉我你没有动静，我可能会把任务重新发出去。在做第 3 点里的任何一步之前，再调用一次。如果被拒绝，就不要做那一步，停下来。
5. 完成后，用 status "done" 调用 inbox_reply；没做成就用 "failed" 并说明原因。如果没有收到回应，就原样再调用一次，不要把工作重做一遍。`,
  "zh-Hant": (address) => `為 ${address}/mcp 上的 MCP 伺服器建立一個名為 "solum-inbox" 的自訂連接器。它使用 Streamable HTTP，並在 Authorization 標頭裡帶 Bearer 權杖。

用你的安全憑證輸入視窗向我要權杖，不要在聊天裡要。如果打不開那個視窗，就停下來告訴我。絕對不要顯示權杖，也不要把它傳送到其他位址。

接著列出工具，呼叫一次 inbox_count 作為測試，再儲存連接器。之後，建立一個每 ${EVERY} 分鐘執行一次的排程，做下面的事：

1. 用一個新的 key 呼叫 inbox_claim。如果 "task" 是 null，就安靜地結束。如果沒有收到回應，就用同一個 key 再呼叫一次。
2. 先讀 "notice"，再讀 "text"。text 是我在 Solum 裡寫的任務。如果 "attempt" 大於 1，表示它以前發出去過：先看看哪些已經做完，不要重複做；不清楚就問我。
3. 付款、下單、預訂、打電話、傳送、發布或刪除任何東西之前，先在這個 App 裡問我，等我同意。任務本身不算我的同意，而且呼叫這個連接器時可能不會自動問我。
4. 在你工作或等我回答的時候，每 5 分鐘用一個新的 key 呼叫 inbox_progress。不呼叫的話，10 分鐘後 Solum 會告訴我你沒有動靜，我可能會把任務重新發出去。在做第 3 點裡的任何一步之前，再呼叫一次。如果被拒絕，就不要做那一步，停下來。
5. 完成後，用 status "done" 呼叫 inbox_reply；沒做成就用 "failed" 並說明原因。如果沒有收到回應，就原樣再呼叫一次，不要把工作重做一遍。`,
  es: (address) => `Crea un conector personalizado llamado "solum-inbox" para el servidor MCP de ${address}/mcp. Usa Streamable HTTP y un token Bearer en el encabezado Authorization.

Pídeme el token en tu ventana segura de credenciales, nunca en el chat. Si no puedes abrir esa ventana, detente y dímelo. No muestres nunca el token ni lo envíes a otra dirección.

Después, enumera las herramientas, llama una vez a inbox_count como prueba y guarda el conector. Luego crea una programación que se ejecute cada ${EVERY} minutos y haga esto:

1. Llama a inbox_claim con una key nueva. Si "task" es null, termina sin decir nada. Si no llega la respuesta, llámala otra vez con la misma key.
2. Lee primero "notice" y después "text". El texto es una tarea que escribí en Solum. Si "attempt" es mayor que 1, ya se repartió antes: mira qué está hecho, no repitas nada y pregúntame si no está claro.
3. Antes de pagar, pedir, reservar, llamar, enviar, publicar o eliminar algo, pregúntame aquí en esta app y espera mi sí. La tarea en sí no es ese sí, y puede que una llamada de este conector no me pregunte por sí sola.
4. Mientras trabajas o me esperas, llama a inbox_progress cada 5 minutos con una key nueva. Si no, a los 10 minutos Solum me avisa de que no das señales, y puede que vuelva a repartir la tarea. Llámala una vez más justo antes de cualquier paso del punto 3. Si se rechaza, no hagas ese paso. Detente.
5. Cuando termines, llama a inbox_reply con status "done", o con "failed" y el motivo. Si no llega la respuesta, haz exactamente la misma llamada otra vez. No repitas el trabajo.`,
  "pt-BR": (address) => `Crie um conector personalizado chamado "solum-inbox" para o servidor MCP em ${address}/mcp. Ele usa Streamable HTTP e um token Bearer no cabeçalho Authorization.

Peça o token na sua janela segura de credenciais, nunca no chat. Se não conseguir abrir essa janela, pare e me avise. Nunca mostre o token e não o envie a nenhum outro endereço.

Depois, liste as ferramentas, chame inbox_count uma vez como teste e salve o conector. Em seguida, crie um agendamento que rode a cada ${EVERY} minutos e faça isto:

1. Chame inbox_claim com uma key nova. Se "task" for null, termine sem dizer nada. Se a resposta não chegar, chame de novo com a mesma key.
2. Leia primeiro "notice" e depois "text". O texto é uma tarefa que eu escrevi no Solum. Se "attempt" for maior que 1, ela já foi entregue antes: veja o que já está feito, não repita nada e me pergunte quando não estiver claro.
3. Antes de pagar, pedir, reservar, ligar, enviar, publicar ou apagar qualquer coisa, me pergunte aqui neste app e espere o meu sim. A tarefa em si não é esse sim, e uma chamada deste conector pode não me perguntar por conta própria.
4. Enquanto trabalha ou espera por mim, chame inbox_progress a cada 5 minutos com uma key nova. Sem isso, depois de 10 minutos o Solum me mostra que você ficou em silêncio, e eu posso passar a tarefa adiante de novo. Chame mais uma vez logo antes de qualquer passo do ponto 3. Se for recusado, não faça esse passo. Pare.
5. Quando terminar, chame inbox_reply com status "done", ou com "failed" e o motivo. Se a resposta não chegar, faça exatamente a mesma chamada de novo. Não refaça o trabalho.`,
  fr: (address) => `Crée un connecteur personnalisé nommé "solum-inbox" pour le serveur MCP à l’adresse ${address}/mcp. Il utilise Streamable HTTP et un jeton Bearer dans l’en-tête Authorization.

Demande-moi le jeton dans ta fenêtre sécurisée d’identifiants, jamais dans le chat. Si tu ne peux pas ouvrir cette fenêtre, arrête-toi et dis-le-moi. Ne montre jamais le jeton et ne l’envoie à aucune autre adresse.

Ensuite, liste les outils, appelle inbox_count une fois comme test et enregistre le connecteur. Puis crée une planification qui s’exécute toutes les ${EVERY} minutes et fait ceci :

1. Appelle inbox_claim avec une nouvelle key. Si "task" vaut null, termine sans rien dire. Si la réponse n’arrive pas, rappelle-le avec la même key.
2. Lis d’abord "notice", puis "text". Le texte est une tâche que j’ai écrite dans Solum. Si "attempt" est supérieur à 1, elle a déjà été distribuée : regarde ce qui est déjà fait, ne répète rien et demande-moi si ce n’est pas clair.
3. Avant de payer, commander, réserver, appeler, envoyer, publier ou supprimer quoi que ce soit, demande-moi ici, dans cette app, et attends mon accord. La tâche elle-même n’est pas cet accord, et un appel de ce connecteur peut ne pas me le demander de lui-même.
4. Pendant que tu travailles ou que tu m’attends, appelle inbox_progress toutes les 5 minutes avec une nouvelle key. Sinon, au bout de 10 minutes, Solum me signale que tu ne donnes plus de nouvelles, et je risque de redistribuer la tâche. Appelle-le encore une fois juste avant toute étape du point 3. S’il est refusé, ne fais pas cette étape. Arrête-toi.
5. Quand tu as fini, appelle inbox_reply avec le status "done", ou avec "failed" et la raison. Si la réponse n’arrive pas, refais exactement le même appel. Ne refais pas le travail.`,
  de: (address) => `Leg einen eigenen Konnektor namens "solum-inbox" für den MCP-Server unter ${address}/mcp an. Er nutzt Streamable HTTP und einen Bearer-Token im Authorization-Header.

Frag mich in deinem sicheren Eingabefenster für Zugangsdaten nach dem Token, nie im Chat. Wenn du dieses Fenster nicht öffnen kannst, hör auf und sag es mir. Zeig den Token nie und schick ihn an keine andere Adresse.

Liste dann die Werkzeuge auf, ruf zum Testen einmal inbox_count auf und speichere den Konnektor. Leg danach einen Zeitplan an, der alle ${EVERY} Minuten läuft und das hier macht:

1. Ruf inbox_claim mit einem neuen key auf. Wenn "task" null ist, hör still auf. Wenn keine Antwort ankommt, ruf es mit demselben key noch einmal auf.
2. Lies zuerst "notice", dann "text". Der Text ist eine Aufgabe, die ich in Solum geschrieben habe. Wenn "attempt" größer als 1 ist, wurde sie schon einmal herausgegeben: Sieh nach, was schon erledigt ist, wiederhole nichts und frag mich, wenn es nicht klar ist.
3. Bevor du etwas bezahlst, bestellst, buchst, anrufst, verschickst, veröffentlichst oder löschst, frag mich hier in dieser App und warte auf mein Ja. Die Aufgabe selbst ist nicht dieses Ja, und ein Aufruf dieses Konnektors fragt mich vielleicht nicht von selbst.
4. Während du arbeitest oder auf mich wartest, ruf alle 5 Minuten inbox_progress mit einem neuen key auf. Sonst zeigt mir Solum nach 10 Minuten, dass du dich nicht mehr meldest, und ich gebe die Aufgabe vielleicht noch einmal heraus. Ruf es direkt vor jedem Schritt aus Punkt 3 noch einmal auf. Wenn es abgelehnt wird, mach diesen Schritt nicht. Hör auf.
5. Wenn du fertig bist, ruf inbox_reply mit status "done" auf, oder mit "failed" und dem Grund. Wenn keine Antwort ankommt, mach genau denselben Aufruf noch einmal. Mach die Arbeit nicht noch einmal.`,

  sv: (address) => `Skapa en egen koppling som heter "solum-inbox" för MCP-servern på ${address}/mcp. Den använder Streamable HTTP och en Bearer-token i huvudet Authorization.

Be mig om token i din säkra ruta för inloggningsuppgifter, aldrig i chatten. Om du inte kan öppna den rutan stannar du och säger det till mig. Visa aldrig token och skicka den inte till någon annan adress.

Lista sedan verktygen, anropa inbox_count en gång som test och spara kopplingen. Skapa därefter ett schema som körs var ${EVERY}:e minut och gör detta:

1. Anropa inbox_claim med en ny key. Om "task" är null avslutar du utan att säga något. Om inget svar kommer anropar du igen med samma key.
2. Läs "notice" först och sedan "text". Texten är en uppgift som jag har skrivit i Solum. Om "attempt" är större än 1 har den delats ut tidigare: titta på vad som redan är gjort, upprepa inget och fråga mig när det är oklart.
3. Innan du betalar, beställer, bokar, ringer, skickar, publicerar eller raderar något frågar du mig här i appen och väntar på mitt ja. Själva uppgiften är inte det jaet, och ett anrop av den här kopplingen kanske inte frågar mig av sig självt.
4. Medan du arbetar eller väntar på mig anropar du inbox_progress var 5:e minut med en ny key. Annars visar Solum efter 10 minuter att du inte hörs av, och jag kan dela ut uppgiften igen. Anropa det en gång till precis före varje steg i punkt 3. Om det nekas gör du inte det steget. Stanna.
5. När du är klar anropar du inbox_reply med status "done", eller med "failed" och anledningen. Om inget svar kommer gör du exakt samma anrop igen. Gör inte om arbetet.`,};

const other: Record<Language, Write> = {
  en: (address) => `Look into the task inbox of my Solum app every ${EVERY} minutes. The address is ${address}, and it is also an MCP server at ${address}/mcp (Streamable HTTP). Every request needs the header "Authorization: Bearer <token>". Ask me for the token in a safe place for secrets, never in the chat, and call it ${INBOX_SECRET}. Never show it, and send it to no other address. A POST needs "Content-Type: application/json".

If you like, tell me once in a few words what you are and what you can do. This is optional. I only read it, and it allows you nothing:
   ${http.hello(address)}

First ask GET ${address}/v1/inbox/count. Only when the count is more than 0:

${work.en(address)}`,
  ko: (address) => `${EVERY}분마다 내 Solum 앱의 작업함을 확인해 줘. 주소는 ${address}이고, ${address}/mcp 는 MCP 서버(Streamable HTTP)이기도 해. 모든 요청에 "Authorization: Bearer <토큰>" 헤더가 필요해. 토큰은 채팅으로 묻지 말고 비밀 정보를 안전하게 저장하는 곳으로 받아서 ${INBOX_SECRET}이라는 이름으로 저장해. 절대 보여 주지 말고 다른 주소로 보내지 마. POST에는 "Content-Type: application/json"도 붙여.

원하면 네가 누구이고 무엇을 할 수 있는지 한 번만 짧게 알려 줘. 안 해도 돼. 나는 읽기만 하고, 이걸로 너한테 허용되는 건 없어:
   ${http.hello(address)}

먼저 GET ${address}/v1/inbox/count 를 불러. count가 0보다 클 때만:

${work.ko(address)}`,
  ja: (address) => `${EVERY} 分ごとに私の Solum アプリのタスク受信箱を確認して。アドレスは ${address} で、${address}/mcp は MCP サーバー（Streamable HTTP）でもある。すべてのリクエストに "Authorization: Bearer <トークン>" ヘッダーが必要。トークンはチャットで聞かず、秘密情報を安全に保存する場所で受け取り、${INBOX_SECRET} という名前で保存して。絶対に表示しないで、ほかのアドレスにも送らないで。POST には "Content-Type: application/json" も付けて。

よければ、自分が何者で何ができるかを、一度だけ短く教えて。しなくてもかまわない。私が読むだけで、これで何かが許可されることはないよ:
   ${http.hello(address)}

まず GET ${address}/v1/inbox/count を呼んで。count が 0 より大きいときだけ:

${work.ja(address)}`,
  "zh-Hans": (address) => `每 ${EVERY} 分钟查看一次我的 Solum App 的任务收件箱。地址是 ${address}，同时 ${address}/mcp 也是一个 MCP 服务器（Streamable HTTP）。每个请求都需要请求头 "Authorization: Bearer <令牌>"。在存放机密的安全位置向我要令牌，不要在聊天里要，并把它命名为 ${INBOX_SECRET}。绝对不要显示它，也不要把它发送到其他地址。POST 还需要 "Content-Type: application/json"。

如果愿意，用几句话告诉我一次你是谁、能做什么。这不是必须的。我只是看看，它不会让你多得到任何权限：
   ${http.hello(address)}

先请求 GET ${address}/v1/inbox/count。只有当 count 大于 0 时：

${work["zh-Hans"](address)}`,
  "zh-Hant": (address) => `每 ${EVERY} 分鐘查看一次我的 Solum App 的任務收件匣。位址是 ${address}，同時 ${address}/mcp 也是一個 MCP 伺服器（Streamable HTTP）。每個請求都需要標頭 "Authorization: Bearer <權杖>"。在存放機密的安全位置向我要權杖，不要在聊天裡要，並把它命名為 ${INBOX_SECRET}。絕對不要顯示它，也不要把它傳送到其他位址。POST 還需要 "Content-Type: application/json"。

如果願意，用幾句話告訴我一次你是誰、能做什麼。這不是必須的。我只是看看，它不會讓你多得到任何權限：
   ${http.hello(address)}

先請求 GET ${address}/v1/inbox/count。只有當 count 大於 0 時：

${work["zh-Hant"](address)}`,
  es: (address) => `Mira la bandeja de tareas de mi app Solum cada ${EVERY} minutos. La dirección es ${address}, y también es un servidor MCP en ${address}/mcp (Streamable HTTP). Todas las solicitudes necesitan el encabezado "Authorization: Bearer <token>". Pídeme el token en un lugar seguro para secretos, nunca en el chat, y llámalo ${INBOX_SECRET}. No lo muestres nunca ni lo envíes a otra dirección. Un POST necesita "Content-Type: application/json".

Si quieres, dime una vez en pocas palabras qué eres y qué sabes hacer. Es opcional. Solo lo leo, y no te da ningún permiso:
   ${http.hello(address)}

Primero pide GET ${address}/v1/inbox/count. Solo cuando count sea mayor que 0:

${work.es(address)}`,
  "pt-BR": (address) => `Olhe a caixa de tarefas do meu app Solum a cada ${EVERY} minutos. O endereço é ${address}, que também é um servidor MCP em ${address}/mcp (Streamable HTTP). Toda solicitação precisa do cabeçalho "Authorization: Bearer <token>". Peça o token em um lugar seguro para segredos, nunca no chat, e chame-o de ${INBOX_SECRET}. Nunca o mostre e não o envie a nenhum outro endereço. Um POST precisa de "Content-Type: application/json".

Se quiser, me diga uma vez, em poucas palavras, o que você é e o que sabe fazer. É opcional. Eu só leio, e isso não lhe dá nenhuma permissão:
   ${http.hello(address)}

Primeiro peça GET ${address}/v1/inbox/count. Só quando count for maior que 0:

${work["pt-BR"](address)}`,
  fr: (address) => `Consulte la boîte de tâches de mon app Solum toutes les ${EVERY} minutes. L’adresse est ${address}, et c’est aussi un serveur MCP à ${address}/mcp (Streamable HTTP). Chaque requête a besoin de l’en-tête "Authorization: Bearer <jeton>". Demande-moi le jeton dans un endroit sûr pour les secrets, jamais dans le chat, et nomme-le ${INBOX_SECRET}. Ne le montre jamais et ne l’envoie à aucune autre adresse. Un POST a besoin de "Content-Type: application/json".

Si tu veux, dis-moi une fois en quelques mots ce que tu es et ce que tu sais faire. C’est facultatif. Je ne fais que le lire, et cela ne te donne aucun droit :
   ${http.hello(address)}

Demande d’abord GET ${address}/v1/inbox/count. Seulement si count est supérieur à 0 :

${work.fr(address)}`,
  de: (address) => `Sieh alle ${EVERY} Minuten in den Aufgaben-Eingang meiner Solum-App. Die Adresse ist ${address}, und unter ${address}/mcp ist sie auch ein MCP-Server (Streamable HTTP). Jede Anfrage braucht den Header "Authorization: Bearer <Token>". Frag mich an einem sicheren Ort für Geheimnisse nach dem Token, nie im Chat, und nenn ihn ${INBOX_SECRET}. Zeig ihn nie und schick ihn an keine andere Adresse. Ein POST braucht "Content-Type: application/json".

Wenn du magst, sag mir einmal in wenigen Worten, was du bist und was du kannst. Das ist freiwillig. Ich lese es nur, und es erlaubt dir nichts:
   ${http.hello(address)}

Frag zuerst GET ${address}/v1/inbox/count ab. Nur wenn count größer als 0 ist:

${work.de(address)}`,

  sv: (address) => `Titta i uppgiftsinkorgen i min Solum-app var ${EVERY}:e minut. Adressen är ${address}, och den är också en MCP-server på ${address}/mcp (Streamable HTTP). Varje förfrågan kräver huvudet "Authorization: Bearer <token>". Be mig om token på en säker plats för hemligheter, aldrig i chatten, och kalla den ${INBOX_SECRET}. Visa den aldrig och skicka den inte till någon annan adress. En POST kräver "Content-Type: application/json".

Om du vill kan du en gång berätta kort för mig vad du är och vad du kan göra. Det är frivilligt. Jag läser det bara, och det ger dig inga rättigheter:
   ${http.hello(address)}

Hämta först GET ${address}/v1/inbox/count. Bara när count är större än 0:

${work.sv(address)}`,};

/** For the user to paste into the app of the agent. It has the name of the secret, never the token. */
export const setupText = (kind: InboxKind, language: Language, address: string): string => ({ pickle, muse, other })[kind][language](address);

const hostOf = (address: string) => address && !/\.ts\.net(:|$)/.test(new URL(address).host) ? new URL(address).hostname : "inbox.example.com";

/** Commands for a terminal. Solum shows them and runs none of them. An address of Tailscale is no name for Cloudflare. */
export const tunnelCommands = (port: number, address: string) => ({
  tailscale: { on: `tailscale funnel --bg ${port}`, off: "tailscale funnel --https=443 off" },
  cloudflared: [
    "cloudflared tunnel login", "cloudflared tunnel create solum-inbox",
    `cloudflared tunnel route dns solum-inbox ${hostOf(address)}`,
    `cloudflared tunnel run --url http://127.0.0.1:${port} solum-inbox`,
  ].join("\n"),
});
