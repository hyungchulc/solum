import { randomUUID } from "node:crypto";
import {
  Conversations, HomeTaskClosures, TaskWorkerNotSent, appLanguage, languageOfMessage, askTaskAnswer, forTask, isPrivateTask, isIncognito, taskAnswerPayload, taskOutcome, workerModel, workspaceKey,
  type AssistantReply, type Language, type Routing, type TaskAdmission, type TaskAdmissions, type TaskAnswerReceipt, type TaskAnswerWhy, type TaskDispatch, type TaskOutcome, type OneDb,
} from "@solum/core";
import { countTurnOfSolum } from "./homeConversation.js";

type Answered = AssistantReply & { routing?: Routing };
export type TaskAnswerState = "due" | "sending" | "model" | "plain" | "none";
interface StartRow { state: string; started_at: string; answer_state: TaskAnswerState; answer_digest: string | null; answer_owner: string | null }
export interface TaskAnswerHost {
  /** Whether the settings and the privacy of the moment are still the ones that the run was approved under. */
  current(run: TaskAdmission): boolean;
  running(runId: string): boolean;
  closing(): boolean;
}

/** The parts of a result that a chat shows when no model wrote the answer. The whole of it stays in the Task. */
const PLAIN_CHARS = 2_000;
/** No run can take that long, so its owner is gone, whoever has its process number now. */
const LONGEST_MS = 12 * 3_600_000;
/** How often the Task records whose decision waited for a turn of Home are looked at again. */
const RETRY_MS = 250;
const owners = new Set<string>();
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/**
 * Tells in the chat that began a Task how it ended, once. When the user approved that step with the plan, the model that they
 * talk to puts the results together, in one request. That it goes is written down right before, so a crash, a second window or a
 * restart can never send another one. In every other case Solum says itself what the workers returned, and asks nobody.
 */
export class TaskAnswers {
  private readonly owner = `${process.pid}:${randomUUID()}`;
  private readonly open = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private readonly closures: HomeTaskClosures;
  private retry?: NodeJS.Timeout;
  constructor(private readonly db: OneDb, private readonly admissions: TaskAdmissions, private readonly dispatch: TaskDispatch, private readonly host: TaskAnswerHost) {
    owners.add(this.owner);
    this.closures = new HomeTaskClosures(db);
  }

  /** In the transaction that starts the run. Without a digest the user approved the workers only. */
  expect(runId: string, digest: string | undefined): void {
    this.db.sqlite.prepare("UPDATE task_api_starts SET answer_state = 'due', answer_digest = ?, answer_owner = ? WHERE run_id = ?").run(digest ?? null, this.owner, runId);
  }

  anyAsking(): boolean { return [...this.open.keys()].some((runId) => this.asking(runId)); }
  asking(runId: string): boolean { return this.open.has(runId) && this.row(runId)?.answer_state === "sending"; }
  stop(runId: string): void { this.open.get(runId)?.controller.abort(); }
  async close(): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    for (const { controller } of this.open.values()) controller.abort();
    await Promise.allSettled([...this.open.values()].map(({ done }) => done));
    owners.delete(this.owner);
  }

  /** The Task record of a run whose answer is in the chat waits for a turn of Home that is being answered (see `HomeTaskClosures`). */
  private retryLater(): void {
    if (this.retry || this.host.closing()) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      try {
        this.closures.settle();
        if (this.closures.pending().length) this.retryLater();
      } catch (error) { console.error(`The results of a Task: ${(error as Error).message}`); }
    }, RETRY_MS).unref();
  }

  /** The workers are done. The caller does not wait. */
  tell(runId: string): void {
    if (this.open.has(runId)) return;
    const controller = new AbortController();
    const done = this.db.writing(() => this.run(runId, controller.signal))
      .catch((error: Error) => console.error(`The results of a Task: ${error.message}`)).finally(() => { this.open.delete(runId); });
    this.open.set(runId, { controller, done });
  }

  /** What a crash or an incognito session left open. Nobody is asked any more: Solum says what it knows. */
  settle(): void {
    if (isIncognito(this.db)) return;
    const rows = this.db.sqlite.prepare("SELECT run_id, started_at, answer_state, answer_owner FROM task_api_starts WHERE workspace = ? AND answer_state IN ('due', 'sending')").all(workspaceKey(this.db));
    for (const { run_id, started_at, answer_state, answer_owner } of rows) {
      const runId = String(run_id), mine = answer_owner === this.owner;
      if (mine ? this.host.running(runId) || this.open.has(runId) : !this.gone(String(answer_owner), String(started_at))) continue;
      this.write(runId, { why: answer_state === "sending" ? "no_answer" : "interrupted" });
    }
    // Those from before the record was closed: the answer of a Task that Home made is in the chat, so its Task is
    // closed (or says what is missing) once. After this the decision is kept, also across a restart.
    this.closures.settle();
    if (this.closures.pending().length) this.retryLater();
  }
  private gone(owner: string, startedAt: string): boolean {
    const pid = Number(owner.split(":")[0]);
    return !owners.has(owner) && (pid === process.pid || !Number.isSafeInteger(pid) || pid <= 0 || !alive(pid)) || Date.now() - Date.parse(startedAt) > LONGEST_MS;
  }

  private row(runId: string): StartRow | undefined {
    return this.db.sqlite.prepare("SELECT state, started_at, answer_state, answer_digest, answer_owner FROM task_api_starts WHERE run_id = ? AND workspace = ?").get(runId, workspaceKey(this.db)) as unknown as StartRow | undefined;
  }

  private async run(runId: string, signal: AbortSignal): Promise<void> {
    // Nothing is written in a session. What is due is said when it is over.
    if (isIncognito(this.db) || this.row(runId)?.answer_state !== "due") return;
    let why = this.refusal(runId), reply: Answered | undefined;
    if (!why) {
      try { reply = await this.ask(runId, signal); }
      catch (error) { why = error instanceof TaskWorkerNotSent ? this.refusal(runId) ?? "not_sent" : "no_answer"; }
    }
    this.write(runId, reply ?? { why });
  }

  private async ask(runId: string, signal: AbortSignal): Promise<Answered> {
    const run = this.admissions.peek(runId), payload = run && taskAnswerPayload(this.db, run);
    if (!run?.plan || !payload) throw new TaskWorkerNotSent();
    const { plan } = run;
    return forTask(this.db, run, () => askTaskAnswer(this.db, payload, plan, this.dispatch.snapshot(runId).workers, { signal, admit: () => {
      const goes = this.db.transaction(() => !signal.aborted && !isIncognito(this.db) && !this.refusal(runId) && !!run.conversationId && !!new Conversations(this.db).get(run.conversationId) &&
        this.db.sqlite.prepare("UPDATE task_api_starts SET answer_state = 'sending' WHERE run_id = ? AND workspace = ? AND state IN ('finished', 'uncertain') AND answer_state = 'due' AND answer_owner = ? AND answer_digest = ?")
          .run(runId, workspaceKey(this.db), this.owner, payload.digest).changes === 1);
      if (!goes) throw new TaskWorkerNotSent();
    } }));
  }

  /** Why no model may be asked, as things are now. It changes nothing. */
  private refusal(runId: string): TaskAnswerWhy | undefined {
    const run = this.admissions.peek(runId), workers = this.dispatch.snapshot(runId).workers;
    if (this.host.closing()) return "interrupted";
    if (run?.state === "cancelled") return "cancelled";
    if (!workers.some(({ state }) => state === "succeeded")) return "no_results";
    const digest = this.row(runId)?.answer_digest;
    if (!digest) return "not_approved";
    if (workers.some(({ overBudget }) => overBudget)) return "budget";
    if (run?.state !== "admitted" || !this.host.current(run) || taskAnswerPayload(this.db, run)?.digest !== digest) return "changed";
  }

  /** The answer and the note that it was given, together or not at all. Whoever comes second finds nothing open. */
  private write(runId: string, said: Answered | { why?: TaskAnswerWhy }): void {
    this.db.transaction(() => {
      if (isIncognito(this.db)) return;
      const open = this.row(runId);
      if (open?.answer_state !== "due" && open?.answer_state !== "sending") return;
      const run = this.admissions.peek(runId), record = run && this.db.getRecord(run.recordId), conversations = new Conversations(this.db);
      const reply = "reply" in said ? said : undefined;
      // One worker leaves nothing to put together, so that nobody did needs no reason.
      const why = "why" in said && !(said.why === "not_approved" && run?.plan?.workers.length === 1) ? said.why : undefined;
      let state: TaskAnswerState = "none", answerTurn: number | undefined;
      if (run?.plan && record?.type === "task" && run.conversationId && conversations.get(run.conversationId)) {
        const snapshot = new Map(this.dispatch.snapshot(runId).workers.map((worker) => [worker.workerId, worker]));
        const parts = run.plan.workers.map((worker, index) => {
          const receipt = snapshot.get(worker.id), outcome: TaskOutcome = receipt ? taskOutcome(receipt) : "not_run";
          return { number: index + 1, role: worker.role, by: workerModel(worker), thinking: worker.thinking, outcome, destination: worker.destination, ...(outcome === "done" && { result: receipt!.result ?? "" }) };
        });
        // A Task that the user stopped before anything came is not news to them.
        if (reply || why !== "cancelled" || parts.some(({ outcome }) => outcome === "done")) {
          const receipt: TaskAnswerReceipt = {
            runId, recordId: run.recordId, title: record.title, ...(reply && { model: reply.modelUsed, thinking: run.plan.main.thinking }), ...(why && { why }),
            workers: parts.map(({ role, outcome, thinking, destination: { model, place } }) => ({ role, model, thinking, place: "name" in place ? place.name : place.at, state: outcome })),
          };
          conversations.addInTransaction(run.conversationId, {
            message: "", reply: reply?.reply ?? plainAnswer(this.db, record.body, record.title, parts, why), modelUsed: reply?.modelUsed ?? "solum-local", onDevice: false, context: [], files: [], ...(isPrivateTask(this.db, run) && { privateMode: true as const }),
            ...(reply?.routing && { routing: reply.routing }), ...(reply?.usageId && { usageId: reply.usageId }),
            tools: [{ server: "Solum", tool: "task_results", input: { title: record.title }, outcome: "answered", text: "", taskAnswer: receipt }],
          }, () => true);
          countTurnOfSolum(this.db, run.conversationId);
          state = reply ? "model" : "plain";
          answerTurn = conversations.lastTurn(run.conversationId);
        }
      }
      const usage = reply?.usage;
      this.db.sqlite.prepare("UPDATE task_api_starts SET answer_state = ?, answer_why = ?, answer_tokens = ?, answer_cost_micros = ? WHERE run_id = ?")
        .run(state, why ?? null, usage ? usage.inputTokens + usage.outputTokens : null, usage?.costUsd === undefined ? null : Math.ceil(usage.costUsd * 1_000_000), runId);
      // In this transaction the answer is in the chat, so the Task that Home made is closed now (or names what is
      // missing). Accounted for in the history of the record with a change receipt that can be undone.
      if (state === "model" || state === "plain") {
        if (!this.closures.answered(runId, answerTurn)) this.retryLater();
      }
    });
  }
}

interface Part { number: number; role: string; by: string; outcome: TaskOutcome; result?: string }
type Words = { head: (title: string, done: number, all: number) => string; none?: string; why: Record<TaskAnswerWhy, string>; outcome: Record<TaskOutcome, string>; cut: string; rest: string };
const WORDS: Record<Language, Words> = {
  en: {
    head: (title, done, all) => `The Task “${title}” has ended. Workers that returned a result: ${done} of ${all}.`,
    none: "No model has put the results together or compared them.",
    why: {
      not_approved: "You approved the workers, but not that step.", changed: "The settings or the Task changed after you approved it.", cancelled: "The Task was stopped.", budget: "A worker used more than was planned.",
      no_results: "No worker returned a result.", not_sent: "The model could not be asked.", no_answer: "The model was asked, but no answer arrived. Solum does not ask twice.", interrupted: "Solum was closed or incognito when the workers were done.",
    },
    outcome: { done: "Done", failed: "Failed", unclear: "Unclear. It may have received its part, and is not asked again.", not_run: "Did not run", cancelled: "Cancelled" },
    cut: "(shortened)", rest: "The full results are in the Task.",
  },
  ko: {
    head: (title, done, all) => `작업 “${title}”이(가) 끝났습니다. 결과를 낸 작업자: ${all}명 중 ${done}명.`,
    none: "결과를 하나로 정리하거나 서로 비교한 모델은 없습니다.",
    why: {
      not_approved: "작업자만 승인하시고 이 단계는 승인하지 않으셨습니다.", changed: "승인하신 뒤에 설정이나 작업이 바뀌었습니다.", cancelled: "작업이 중지되었습니다.", budget: "한 작업자가 계획보다 많이 사용했습니다.",
      no_results: "결과를 낸 작업자가 없습니다.", not_sent: "모델에 요청할 수 없었습니다.", no_answer: "모델에 요청했지만 답이 오지 않았습니다. Solum은 두 번 요청하지 않습니다.", interrupted: "작업자가 끝났을 때 Solum이 꺼져 있었거나 시크릿 상태였습니다.",
    },
    outcome: { done: "완료", failed: "실패", unclear: "불확실합니다. 요청을 받았을 수 있으며 다시 요청하지 않습니다.", not_run: "실행되지 않음", cancelled: "취소됨" },
    cut: "(줄임)", rest: "전체 결과는 작업에 있습니다.",
  },
  ja: {
    head: (title, done, all) => `タスク「${title}」が終了しました。結果を返したワーカー: ${all}人中${done}人。`,
    none: "結果をまとめたり比較したりしたモデルはありません。",
    why: {
      not_approved: "ワーカーだけが承認され、この手順は承認されていません。", changed: "承認の後に設定またはタスクが変わりました。", cancelled: "タスクは停止されました。", budget: "計画より多く使用したワーカーがあります。",
      no_results: "結果を返したワーカーはありません。", not_sent: "モデルに依頼できませんでした。", no_answer: "モデルに依頼しましたが、回答は届きませんでした。Solum は二度依頼しません。", interrupted: "ワーカーが終わったとき、Solum が終了していたか、シークレット中でした。",
    },
    outcome: { done: "完了", failed: "失敗", unclear: "不明です。依頼を受け取った可能性があり、再度は依頼しません。", not_run: "実行されませんでした", cancelled: "キャンセル済み" },
    cut: "(省略)", rest: "結果の全文はタスクにあります。",
  },
  "zh-Hans": {
    head: (title, done, all) => `任务“${title}”已结束。共 ${all} 个执行者，${done} 个返回了结果。`,
    why: {
      not_approved: "没有模型汇总结果，因为只批准了执行者。",
      changed: "没有模型汇总结果，因为“设置”或任务在批准之后有变动。",
      cancelled: "没有模型汇总结果，因为任务已停止。",
      budget: "没有模型汇总结果，因为有执行者的用量超出计划。",
      no_results: "没有可以汇总的内容，因为没有执行者返回结果。",
      not_sent: "没有模型汇总结果，因为无法向它提问。",
      no_answer: "已请模型汇总结果，但没有收到回答。不会再次询问。",
      interrupted: "没有模型汇总结果，因为执行者完成时 Solum 已关闭或处于无痕模式。",
    },
    outcome: { done: "完成", failed: "失败", unclear: "任务结果不确定，不会重试", not_run: "没有运行", cancelled: "已取消" },
    cut: "（已缩短）", rest: "完整结果在任务中。",
  },
  "zh-Hant": {
    head: (title, done, all) => `任務「${title}」已結束。共 ${all} 個執行者，${done} 個傳回了結果。`,
    why: {
      not_approved: "沒有模型彙整結果，因為只核准了執行者。",
      changed: "沒有模型彙整結果，因為「設定」或任務在核准後已有變更。",
      cancelled: "沒有模型彙整結果，因為任務已停止。",
      budget: "沒有模型彙整結果，因為有執行者的用量超出計畫。",
      no_results: "沒有可以彙整的內容，因為沒有執行者傳回結果。",
      not_sent: "沒有模型彙整結果，因為無法向它提問。",
      no_answer: "已請模型彙整結果，但沒有收到回答。不會再次詢問。",
      interrupted: "沒有模型彙整結果，因為執行者完成時 Solum 已關閉或處於無痕模式。",
    },
    outcome: { done: "完成", failed: "失敗", unclear: "任務結果不明，不會重試", not_run: "沒有執行", cancelled: "已取消" },
    cut: "（已縮短）", rest: "完整結果在任務中。",
  },
  "es": {
    head: (title, done, all) => `Ha terminado la tarea «${title}». Entregaron resultados ${done} de ${all} agentes auxiliares.`,
    why: {
      not_approved: "Ningún modelo reunió los resultados, porque solo se aprobaron los agentes auxiliares.",
      changed: "Ningún modelo reunió los resultados, porque los ajustes o la tarea cambiaron después de la aprobación.",
      cancelled: "Ningún modelo reunió los resultados, porque la tarea se detuvo.",
      budget: "Ningún modelo reunió los resultados, porque un agente auxiliar usó más de lo previsto.",
      no_results: "No había nada que reunir, porque ningún agente auxiliar entregó un resultado.",
      not_sent: "Ningún modelo reunió los resultados, porque no se le pudo preguntar.",
      no_answer: "Se pidió al modelo que reuniera los resultados, pero no llegó ninguna respuesta. No se le vuelve a preguntar.",
      interrupted: "Ningún modelo reunió los resultados, porque Solum estaba cerrado o en incógnito cuando terminaron los agentes auxiliares.",
    },
    outcome: { done: "Hecho", failed: "Fallida", unclear: "Resultado de la tarea incierto; no se reintenta", not_run: "No se ejecutó", cancelled: "Cancelada" },
    cut: "(abreviado)", rest: "La tarea contiene los resultados completos.",
  },
  "pt-BR": {
    head: (title, done, all) => `A tarefa “${title}” terminou. Dos ${all} executores, ${done} entregaram resultados.`,
    why: {
      not_approved: "Nenhum modelo reuniu os resultados, porque só os executores foram aprovados.",
      changed: "Nenhum modelo reuniu os resultados, porque os ajustes ou a tarefa mudaram depois da aprovação.",
      cancelled: "Nenhum modelo reuniu os resultados, porque a tarefa foi interrompida.",
      budget: "Nenhum modelo reuniu os resultados, porque um executor usou mais do que o planejado.",
      no_results: "Não havia nada para reunir, porque nenhum executor entregou um resultado.",
      not_sent: "Nenhum modelo reuniu os resultados, porque não foi possível consultá-lo.",
      no_answer: "O modelo recebeu o pedido de reunir os resultados, mas nenhuma resposta chegou. Ele não é consultado de novo.",
      interrupted: "Nenhum modelo reuniu os resultados, porque o Solum estava fechado ou no modo anônimo quando os executores terminaram.",
    },
    outcome: { done: "Concluído", failed: "Falhou", unclear: "Resultado da tarefa incerto; sem nova tentativa", not_run: "Não foi executado", cancelled: "Cancelada" },
    cut: "(abreviado)", rest: "Os resultados completos estão na tarefa.",
  },
  "fr": {
    head: (title, done, all) => `La tâche « ${title} » est terminée. Résultats reçus de ${done} exécutants sur ${all}.`,
    why: {
      not_approved: "Aucun modèle n’a rassemblé les résultats, car seuls les exécutants étaient approuvés.",
      changed: "Aucun modèle n’a rassemblé les résultats, car les réglages ou la tâche ont changé après l’accord.",
      cancelled: "Aucun modèle n’a rassemblé les résultats, car la tâche a été arrêtée.",
      budget: "Aucun modèle n’a rassemblé les résultats, car un exécutant a consommé plus que prévu.",
      no_results: "Il n’y avait rien à rassembler, car aucun exécutant n’a renvoyé de résultat.",
      not_sent: "Aucun modèle n’a rassemblé les résultats, car il n’a pas pu être interrogé.",
      no_answer: "Le modèle a été chargé de rassembler les résultats, mais aucune réponse n’est arrivée. Il n’est pas interrogé à nouveau.",
      interrupted: "Aucun modèle n’a rassemblé les résultats, car Solum était fermé ou en mode incognito quand les exécutants ont terminé.",
    },
    outcome: { done: "Terminé", failed: "Échec", unclear: "Résultat de la tâche incertain, pas de nouvel essai", not_run: "Non exécuté", cancelled: "Annulé" },
    cut: "(abrégé)", rest: "Les résultats complets figurent dans la tâche.",
  },
  "de": {
    head: (title, done, all) => `Die Aufgabe „${title}“ ist beendet. Ergebnisse von ${done} von ${all} Workern liegen vor.`,
    why: {
      not_approved: "Kein Modell hat die Ergebnisse zusammengeführt, weil nur die Worker genehmigt waren.",
      changed: "Kein Modell hat die Ergebnisse zusammengeführt, weil sich die Einstellungen oder die Aufgabe nach der Genehmigung geändert haben.",
      cancelled: "Kein Modell hat die Ergebnisse zusammengeführt, weil die Aufgabe gestoppt wurde.",
      budget: "Kein Modell hat die Ergebnisse zusammengeführt, weil ein Worker mehr verbraucht hat als geplant.",
      no_results: "Es gab nichts zusammenzuführen, weil kein Worker ein Ergebnis geliefert hat.",
      not_sent: "Kein Modell hat die Ergebnisse zusammengeführt, weil es nicht gefragt werden konnte.",
      no_answer: "Das Modell wurde gebeten, die Ergebnisse zusammenzuführen, aber es kam keine Antwort. Es wird nicht noch einmal gefragt.",
      interrupted: "Kein Modell hat die Ergebnisse zusammengeführt, weil Solum beendet oder im Inkognito-Modus war, als die Worker fertig waren.",
    },
    outcome: { done: "Erledigt", failed: "Fehlgeschlagen", unclear: "Ausgang der Aufgabe unklar, kein neuer Versuch", not_run: "Lief nicht", cancelled: "Abgebrochen" },
    cut: "(gekürzt)", rest: "Die vollständigen Ergebnisse stehen in der Aufgabe.",
  },
  "sv": {
    head: (title, done, all) => `Uppgiften ”${title}” är avslutad. ${done} av ${all} utförare lämnade resultat.`,
    why: {
      not_approved: "Ingen modell sammanställde resultaten, eftersom bara utförarna godkändes.",
      changed: "Ingen modell sammanställde resultaten, eftersom inställningarna eller uppgiften ändrades efter godkännandet.",
      cancelled: "Ingen modell sammanställde resultaten, eftersom uppgiften stoppades.",
      budget: "Ingen modell sammanställde resultaten, eftersom en utförare använde mer än planerat.",
      no_results: "Det fanns inget att sammanställa, eftersom ingen utförare gav något resultat.",
      not_sent: "Ingen modell sammanställde resultaten, eftersom den inte kunde tillfrågas.",
      no_answer: "Modellen ombads sammanställa resultaten, men inget svar kom. Den tillfrågas inte igen.",
      interrupted: "Ingen modell sammanställde resultaten, eftersom Solum var stängt eller i inkognitoläge när utförarna var klara.",
    },
    outcome: { done: "Klar", failed: "Misslyckades", unclear: "Uppgiftens resultat är osäkert, inget nytt försök görs", not_run: "Kördes inte", cancelled: "Avbruten" },
    cut: "(förkortat)", rest: "Alla resultat finns i uppgiften.",
  },
};

/** One answer that no model wrote. What a worker returned stands as a quotation, so it never looks like words of Solum. */
function plainAnswer(db: OneDb, request: string, title: string, parts: readonly Part[], why: TaskAnswerWhy | undefined): string {
  const locale = languageOfMessage(request, appLanguage(db));
  const words = WORDS[locale], done = parts.filter(({ outcome }) => outcome === "done").length;
  const line = (text: string) => text.replace(/\s+/g, " ").trim();
  return [
    words.head(line(title), done, parts.length) + (why ? " " + [words.none, words.why[why]].filter(Boolean).join(" ") : ""),
    ...parts.map(({ number, role, by, outcome, result }) => {
      const cut = result !== undefined && result.length > PLAIN_CHARS;
      return `**${number}. ${line(role)}** · ${by} · ${words.outcome[outcome]}${cut ? ` ${words.cut}` : ""}${result === undefined ? "" : "\n\n" + (cut ? result.slice(0, PLAIN_CHARS).replace(/[\uD800-\uDBFF]$/, "") + "…" : result).split(/\r?\n/).map((text) => `> ${text}`).join("\n")}`;
    }),
    words.rest,
  ].join("\n\n");
}
