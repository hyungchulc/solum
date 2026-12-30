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
};

type Write = (address: string) => string;
const http = {
  hello: (address: string) => `POST ${address}/v1/inbox/hello  {"about": "…", "can": ["…", "…"]}`,
  claim: (address: string) => `POST ${address}/v1/inbox/claim  {"key": "…"}`,
  progress: (address: string) => `POST ${address}/v1/inbox/progress  {"claim": "…", "text": "…", "key": "…"}`,
  reply: (address: string) => `POST ${address}/v1/inbox/reply  {"claim": "…", "text": "…", "status": "done"}`,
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
   できなかったときは "done" の代わりに "failed" を使い、理由を書いて。応答が届かなければ、まったく同じ内容をもう一度送って。作業はやり直さないで。
6. 401、404、409 のときは "error" を読んで止まって。429 や 5xx のときは 1 分待ってやり直して。`,
};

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
};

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
};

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
};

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
