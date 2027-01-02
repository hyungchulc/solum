import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  Conversations, HomeTaskClosures, TaskWorkerNotSent, appLanguage, languageOfMessage, askTaskAnswer, forTask, isPrivateTask, isIncognito, isSafeMode, taskAnswerTurn, taskJoiners, taskOutcome, whyFull, workerName, workspaceKey,
  type AssistantReply, type Destination, type Language, type Routing, type TaskAdmission, type TaskAdmissions, type TaskAnswerReceipt, type TaskAnswerWhy, type TaskDispatch, type TaskJoiner, type TaskOutcome, type TaskPlan, type TaskThinking, type OneDb,
} from "@solum/core";
import { countTurnOfSolum } from "./homeConversation.js";

type Answered = AssistantReply & { routing?: Routing; thinking?: TaskThinking };
export type TaskAnswerState = "due" | "sending" | "model" | "plain" | "none";
interface StartRow { state: string; started_at: string; finished_at: string | null; answer_state: TaskAnswerState }
export interface TaskAnswerHost {
  /** Whether this model may have the results, by the settings and the projects of the moment. */
  allowed(run: TaskAdmission, to: Destination): boolean;
  running(runId: string): boolean;
  closing(): boolean;
}

/** The parts of a result that a chat shows when no model wrote the answer. The whole of it stays in the Task. */
const PLAIN_CHARS = 2_000;
/** No run can take that long, so its owner is gone, whoever has its process number now. */
const LONGEST_MS = 12 * 3_600_000;
/** How often the records that wait for a turn of Home are looked at again. */
const RETRY_MS = 250;
/** When nobody could put the results together, they are all asked once more: right after the start of a computer there can be no network yet. */
const AGAIN_MS = 15_000;
const owners = new Set<string>();
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/**
 * Tells in the chat that began a Task how it ended, once. The model that the user talks to puts the results together, or one that has
 * just given a result when that one cannot. Only when nobody can, Solum lists itself what the workers returned. One worker leaves
 * nothing to put together, so what it returned is the answer. The same result then goes into the notes of the Task, also of one that no
 * chat began.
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

  /** In the transaction that starts the run, also when it goes on after an earlier end. */
  expect(runId: string): void {
    this.closures.forget(runId);
    this.db.sqlite.prepare("UPDATE task_api_starts SET answer_state = 'due', answer_why = NULL, answer_owner = ? WHERE run_id = ?").run(this.owner, runId);
  }

  /** The runs whose workers are done and whose answer is on its way. */
  answering(): string[] { return [...this.open.keys()]; }
  stop(runId: string): void { this.open.get(runId)?.controller.abort(); }
  async close(): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    for (const { controller } of this.open.values()) controller.abort();
    await Promise.allSettled([...this.open.values()].map(({ done }) => done));
    owners.delete(this.owner);
  }

  /** A record waits for a turn of Home that is being answered, see `HomeTaskClosures`. */
  private retryLater(): void {
    if (this.retry || this.host.closing()) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      try { this.settleRecords(); } catch (error) { console.error(`The results of a Task: ${(error as Error).message}`); }
    }, RETRY_MS).unref();
  }
  private settleRecords(): void {
    this.closures.settle((runId) => this.notesOf(runId));
    if (this.closures.pending().length) this.retryLater();
  }

  /** The workers are done. The caller does not wait. */
  tell(runId: string): void {
    if (this.open.has(runId)) return;
    const controller = new AbortController();
    const done = this.db.writing(() => this.run(runId, controller.signal))
      .catch((error: Error) => console.error(`The results of a Task: ${error.message}`)).finally(() => { this.open.delete(runId); });
    this.open.set(runId, { controller, done });
  }

  /** What a stop of Solum, safe mode or an incognito session left open goes on now. */
  settle(): void {
    if (isIncognito(this.db) || isSafeMode(this.db.workspaceDir)) return;
    const open = "state <> 'running' AND answer_state IN ('due', 'sending')";
    for (const { run_id, started_at, answer_owner } of this.db.sqlite.prepare(`SELECT run_id, started_at, answer_owner FROM task_api_starts WHERE workspace = ? AND ${open}`).all(workspaceKey(this.db))) {
      const runId = String(run_id), mine = answer_owner === this.owner;
      if (mine ? this.host.running(runId) || this.open.has(runId) : !this.gone(String(answer_owner), String(started_at))) continue;
      // Of two that find it at the same time, one takes it over.
      if (this.db.sqlite.prepare(`UPDATE task_api_starts SET answer_state = 'due', answer_owner = ? WHERE run_id = ? AND answer_owner IS ? AND ${open}`).run(this.owner, runId, answer_owner!).changes === 1) this.tell(runId);
    }
    this.settleRecords();
  }
  private gone(owner: string, startedAt: string): boolean {
    const pid = Number(owner.split(":")[0]);
    return !owners.has(owner) && (pid === process.pid || !Number.isSafeInteger(pid) || pid <= 0 || !alive(pid)) || Date.now() - Date.parse(startedAt) > LONGEST_MS;
  }

  private row(runId: string): StartRow | undefined {
    return this.db.sqlite.prepare("SELECT state, started_at, finished_at, answer_state FROM task_api_starts WHERE run_id = ? AND workspace = ?").get(runId, workspaceKey(this.db)) as unknown as StartRow | undefined;
  }

  private async run(runId: string, signal: AbortSignal): Promise<void> {
    // Nothing is written in a session. What is due is said when it is over.
    if (isIncognito(this.db) || this.row(runId)?.answer_state !== "due") return;
    let why = this.refusal(runId), reply: Answered | undefined;
    const run = this.admissions.peek(runId), joins = !why && run?.plan && run.plan.workers.length > 1 && this.chatOf(run);
    for (const pause of joins ? [0, AGAIN_MS] : []) {
      if (pause) await wait(pause, undefined, { signal, ref: false }).catch(() => undefined);
      for (const to of this.joiners(run!)) {
        if (signal.aborted) break;
        try { reply = { ...await this.ask(run!, to, signal), thinking: to.thinking }; break; }
        catch (error) { why = error instanceof TaskWorkerNotSent ? why ?? "not_sent" : "no_answer"; }
      }
      // It stays due, and the next start or the end of the session goes on with it.
      if (!reply && (this.host.closing() || isIncognito(this.db))) return;
      if (reply || signal.aborted) break;
    }
    this.write(runId, reply ?? { why: this.refusal(runId) ?? why });
  }

  /** The chat that began it, as long as the user keeps it. */
  private chatOf({ conversationId }: TaskAdmission) { return conversationId ? new Conversations(this.db).get(conversationId) : undefined; }

  /** In the order in which they are asked. Who has nothing left of a limit comes last. */
  private joiners(run: TaskAdmission): TaskJoiner[] {
    const full = ({ destination: { model, place } }: TaskJoiner) => Number(!!whyFull(this.db, model, place.at === "here"));
    return taskJoiners(run.plan!, this.dispatch.snapshot(run.id).workers).filter(({ destination }) => this.host.allowed(run, destination)).sort((a, b) => full(a) - full(b));
  }

  private ask(run: TaskAdmission, to: TaskJoiner, signal: AbortSignal): Promise<Answered> {
    return forTask(this.db, run, () => askTaskAnswer(this.db, run, to, this.dispatch.snapshot(run.id).workers, { signal, admit: () => {
      const goes = this.db.transaction(() => !signal.aborted && !isIncognito(this.db) && !this.refusal(run.id) && this.host.allowed(run, to.destination) && !!this.chatOf(run) &&
        this.db.sqlite.prepare("UPDATE task_api_starts SET answer_state = 'sending' WHERE run_id = ? AND workspace = ? AND state <> 'running' AND answer_state IN ('due', 'sending') AND answer_owner = ?")
          .run(run.id, workspaceKey(this.db), this.owner).changes === 1);
      if (!goes) throw new TaskWorkerNotSent();
    } }));
  }

  /** Why no model may be asked, as things are now. It changes nothing. */
  private refusal(runId: string): TaskAnswerWhy | undefined {
    const run = this.admissions.peek(runId), workers = this.dispatch.snapshot(runId).workers;
    if (run?.state === "cancelled") return "cancelled";
    if (!workers.some(({ state }) => state === "succeeded")) return "no_results";
    if (!run?.plan || run.plan.workers.length > 1 && !this.joiners(run).length) return "changed";
  }

  private partsOf({ id }: TaskAdmission, { workers }: TaskPlan) {
    const snapshot = new Map(this.dispatch.snapshot(id).workers.map((worker) => [worker.workerId, worker]));
    return workers.map(({ id, role, destination, thinking }, index) => {
      const receipt = snapshot.get(id), outcome: TaskOutcome = receipt ? taskOutcome(receipt) : "not_run";
      return { number: index + 1, role, by: workerName(destination), thinking, outcome, destination, ...(outcome === "done" && { result: receipt!.result ?? "" }) };
    });
  }

  /** What the notes of the Task get: the answer of the chat, or all that the workers returned when no model has put it together. Undefined when nothing came. */
  private notesOf(runId: string): string | undefined {
    const run = this.admissions.peek(runId), record = run && this.db.getRecord(run.recordId), start = this.row(runId);
    if (!run?.plan || !record || !start) return;
    const parts = this.partsOf(run, run.plan), locale = languageOfMessage(run.plan.order?.text ?? record.body, appLanguage(this.db));
    if (!parts.some(({ result }) => result?.trim())) return;
    const answer = start.answer_state === "model" ? taskAnswerTurn(this.db, run.conversationId, runId)?.reply : undefined;
    const at = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(start.finished_at ?? start.started_at));
    return `## ${WORDS[locale].result} · ${at}\n\n${(answer ?? (parts.length === 1 ? parts[0]!.result! : wholeAnswer(locale, parts))).trim()}`;
  }

  /** The answer and the note that it was given, together or not at all. Whoever comes second finds nothing open. */
  private write(runId: string, said: Answered | { why?: TaskAnswerWhy }): void {
    this.db.transaction(() => {
      if (isIncognito(this.db)) return;
      const open = this.row(runId);
      if (open?.answer_state !== "due" && open?.answer_state !== "sending") return;
      const run = this.admissions.peek(runId), record = run && this.db.getRecord(run.recordId), conversations = new Conversations(this.db);
      const reply = "reply" in said ? said : undefined, why = "why" in said ? said.why : undefined;
      let state: TaskAnswerState = "none";
      if (run?.plan && record?.type === "task" && run.conversationId && this.chatOf(run)) {
        const parts = this.partsOf(run, run.plan);
        // A Task that the user stopped before anything came is not news to them.
        if (reply || why !== "cancelled" || parts.some(({ outcome }) => outcome === "done")) {
          const locale = languageOfMessage(run.plan.order?.text ?? record.body, appLanguage(this.db)), missing = reply ? missingLine(locale, parts) : undefined;
          const alone = parts.length === 1 && parts[0]!.outcome === "done" ? parts[0] : undefined;
          const receipt: TaskAnswerReceipt = {
            runId, recordId: run.recordId, title: record.title, ...(reply && { model: reply.modelUsed, thinking: reply.thinking }), ...(why && { why }),
            workers: parts.map(({ role, outcome, thinking, destination: { model, place } }) => ({ role, model, thinking, place: "name" in place ? place.name : place.at, state: outcome })),
          };
          conversations.addInTransaction(run.conversationId, {
            message: "", reply: reply ? reply.reply + (missing ? "\n\n" + missing : "") : alone ? alone.result! : plainAnswer(locale, record.title, parts, why), modelUsed: reply?.modelUsed ?? alone?.destination.model ?? "solum-local", onDevice: false, context: [], files: [], ...(isPrivateTask(this.db, run) && { privateMode: true as const }),
            ...(reply?.routing && { routing: reply.routing }), ...(reply?.usageId && { usageId: reply.usageId }),
            tools: [{ server: "Solum", tool: "task_results", input: { title: record.title }, outcome: "answered", text: "", taskAnswer: receipt }],
          }, () => true);
          countTurnOfSolum(this.db, run.conversationId);
          state = reply ? "model" : "plain";
        }
      }
      this.db.sqlite.prepare("UPDATE task_api_starts SET answer_state = ?, answer_why = ? WHERE run_id = ?").run(state, why ?? null, runId);
      if (!this.closures.answered(runId, this.notesOf(runId))) this.retryLater();
    });
  }
}

interface Part { number: number; role: string; by: string; outcome: TaskOutcome; result?: string }
type Words = { /** The heading of it in the notes of the Task. */ result: string; head: (title: string, done: number, all: number) => string; none?: string; why: Record<TaskAnswerWhy, string>; outcome: Record<TaskOutcome, string>; missing: string; cut: string; rest: string };
const WORDS: Record<Language, Words> = {
  en: {
    result: "Result",
    head: (title, done, all) => `The Task “${title}” has ended. Workers that returned a result: ${done} of ${all}.`,
    none: "No model has put the results together or compared them.",
    why: {
      changed: "The settings or a project let no model have the results now.", cancelled: "The Task was stopped.",
      no_results: "No worker returned a result.", not_sent: "No model could be asked.", no_answer: "No model answered.",
    },
    outcome: { done: "Done", failed: "Failed", interrupted: "Interrupted", not_run: "Did not run", cancelled: "Cancelled" }, missing: "Missing",
    cut: "(shortened)", rest: "The full results are in the Task.",
  },
  ko: {
    result: "결과",
    head: (title, done, all) => `작업 “${title}”이(가) 끝났습니다. 결과를 낸 작업자: ${all}명 중 ${done}명.`,
    none: "결과를 하나로 정리하거나 서로 비교한 모델은 없습니다.",
    why: {
      changed: "지금 설정이나 프로젝트에서는 결과를 모델에 보낼 수 없습니다.", cancelled: "작업이 중지되었습니다.",
      no_results: "결과를 낸 작업자가 없습니다.", not_sent: "요청할 수 있는 모델이 없었습니다.", no_answer: "답한 모델이 없습니다.",
    },
    outcome: { done: "완료", failed: "실패", interrupted: "중단됨", not_run: "실행되지 않음", cancelled: "취소됨" }, missing: "빠진 부분",
    cut: "(줄임)", rest: "전체 결과는 작업에 있습니다.",
  },
  ja: {
    result: "結果",
    head: (title, done, all) => `タスク「${title}」が終了しました。結果を返したワーカー: ${all}人中${done}人。`,
    none: "結果をまとめたり比較したりしたモデルはありません。",
    why: {
      changed: "現在の設定またはプロジェクトでは、結果をモデルに送れません。", cancelled: "タスクは停止されました。",
      no_results: "結果を返したワーカーはありません。", not_sent: "依頼できるモデルがありませんでした。", no_answer: "回答したモデルはありません。",
    },
    outcome: { done: "完了", failed: "失敗", interrupted: "中断", not_run: "実行されませんでした", cancelled: "キャンセル済み" }, missing: "足りない部分",
    cut: "(省略)", rest: "結果の全文はタスクにあります。",
  },
  "zh-Hans": {
    result: "结果",
    head: (title, done, all) => `任务“${title}”已结束。共 ${all} 个执行者，${done} 个返回了结果。`,
    why: {
      changed: "没有模型汇总结果，因为目前的“设置”或项目不允许把结果发给模型。",
      cancelled: "没有模型汇总结果，因为任务已停止。",
      no_results: "没有可以汇总的内容，因为没有执行者返回结果。",
      not_sent: "没有模型汇总结果，因为没有可以提问的模型。",
      no_answer: "已请模型汇总结果，但没有模型回答。",
    },
    outcome: { done: "完成", failed: "失败", interrupted: "已中断", not_run: "没有运行", cancelled: "已取消" }, missing: "缺少的部分",
    cut: "（已缩短）", rest: "完整结果在任务中。",
  },
  "zh-Hant": {
    result: "結果",
    head: (title, done, all) => `任務「${title}」已結束。共 ${all} 個執行者，${done} 個傳回了結果。`,
    why: {
      changed: "沒有模型彙整結果，因為目前的「設定」或專案不允許把結果傳給模型。",
      cancelled: "沒有模型彙整結果，因為任務已停止。",
      no_results: "沒有可以彙整的內容，因為沒有執行者傳回結果。",
      not_sent: "沒有模型彙整結果，因為沒有可以提問的模型。",
      no_answer: "已請模型彙整結果，但沒有模型回答。",
    },
    outcome: { done: "完成", failed: "失敗", interrupted: "已中斷", not_run: "沒有執行", cancelled: "已取消" }, missing: "缺少的部分",
    cut: "（已縮短）", rest: "完整結果在任務中。",
  },
  "es": {
    result: "Resultado",
    head: (title, done, all) => `Ha terminado la tarea «${title}». Entregaron resultados ${done} de ${all} agentes auxiliares.`,
    why: {
      changed: "Ningún modelo reunió los resultados, porque los ajustes o un proyecto no permiten ahora enviárselos.",
      cancelled: "Ningún modelo reunió los resultados, porque la tarea se detuvo.",
      no_results: "No había nada que reunir, porque ningún agente auxiliar entregó un resultado.",
      not_sent: "Ningún modelo reunió los resultados, porque no se pudo preguntar a ninguno.",
      no_answer: "Se pidió reunir los resultados, pero ningún modelo respondió.",
    },
    outcome: { done: "Hecho", failed: "Fallida", interrupted: "Interrumpida", not_run: "No se ejecutó", cancelled: "Cancelada" }, missing: "Falta",
    cut: "(abreviado)", rest: "La tarea contiene los resultados completos.",
  },
  "pt-BR": {
    result: "Resultado",
    head: (title, done, all) => `A tarefa “${title}” terminou. Dos ${all} executores, ${done} entregaram resultados.`,
    why: {
      changed: "Nenhum modelo reuniu os resultados, porque os ajustes ou um projeto não permitem enviá-los agora.",
      cancelled: "Nenhum modelo reuniu os resultados, porque a tarefa foi interrompida.",
      no_results: "Não havia nada para reunir, porque nenhum executor entregou um resultado.",
      not_sent: "Nenhum modelo reuniu os resultados, porque não foi possível consultar nenhum.",
      no_answer: "Foi pedido que os resultados fossem reunidos, mas nenhum modelo respondeu.",
    },
    outcome: { done: "Concluído", failed: "Falhou", interrupted: "Interrompida", not_run: "Não foi executado", cancelled: "Cancelada" }, missing: "Falta",
    cut: "(abreviado)", rest: "Os resultados completos estão na tarefa.",
  },
  "fr": {
    result: "Résultat",
    head: (title, done, all) => `La tâche « ${title} » est terminée. Résultats reçus de ${done} exécutants sur ${all}.`,
    why: {
      changed: "Aucun modèle n’a rassemblé les résultats, car les réglages ou un projet ne permettent pas de les lui envoyer pour l’instant.",
      cancelled: "Aucun modèle n’a rassemblé les résultats, car la tâche a été arrêtée.",
      no_results: "Il n’y avait rien à rassembler, car aucun exécutant n’a renvoyé de résultat.",
      not_sent: "Aucun modèle n’a rassemblé les résultats, car aucun n’a pu être interrogé.",
      no_answer: "Solum a demandé de rassembler les résultats, mais aucun modèle n’a répondu.",
    },
    outcome: { done: "Terminé", failed: "Échec", interrupted: "Interrompu", not_run: "Non exécuté", cancelled: "Annulé" }, missing: "Il manque",
    cut: "(abrégé)", rest: "Les résultats complets figurent dans la tâche.",
  },
  "de": {
    result: "Ergebnis",
    head: (title, done, all) => `Die Aufgabe „${title}“ ist beendet. Ergebnisse von ${done} von ${all} Workern liegen vor.`,
    why: {
      changed: "Kein Modell hat die Ergebnisse zusammengeführt, weil die Einstellungen oder ein Projekt das gerade nicht erlauben.",
      cancelled: "Kein Modell hat die Ergebnisse zusammengeführt, weil die Aufgabe gestoppt wurde.",
      no_results: "Es gab nichts zusammenzuführen, weil kein Worker ein Ergebnis geliefert hat.",
      not_sent: "Kein Modell hat die Ergebnisse zusammengeführt, weil keines gefragt werden konnte.",
      no_answer: "Solum hat darum gebeten, die Ergebnisse zusammenzuführen, aber kein Modell hat geantwortet.",
    },
    outcome: { done: "Erledigt", failed: "Fehlgeschlagen", interrupted: "Unterbrochen", not_run: "Lief nicht", cancelled: "Abgebrochen" }, missing: "Es fehlt",
    cut: "(gekürzt)", rest: "Die vollständigen Ergebnisse stehen in der Aufgabe.",
  },
  "sv": {
    result: "Resultat",
    head: (title, done, all) => `Uppgiften ”${title}” är avslutad. ${done} av ${all} utförare lämnade resultat.`,
    why: {
      changed: "Ingen modell sammanställde resultaten, eftersom inställningarna eller ett projekt inte tillåter det just nu.",
      cancelled: "Ingen modell sammanställde resultaten, eftersom uppgiften stoppades.",
      no_results: "Det fanns inget att sammanställa, eftersom ingen utförare gav något resultat.",
      not_sent: "Ingen modell sammanställde resultaten, eftersom ingen kunde tillfrågas.",
      no_answer: "Solum bad om en sammanställning av resultaten, men ingen modell svarade.",
    },
    outcome: { done: "Klar", failed: "Misslyckades", interrupted: "Avbruten", not_run: "Kördes inte", cancelled: "Avbruten" }, missing: "Saknas",
    cut: "(förkortat)", rest: "Alla resultat finns i uppgiften.",
  },
};

const line = (text: string) => text.replace(/\s+/g, " ").trim();
/** Below an answer that a model wrote. Undefined when nothing is missing. */
function missingLine(locale: Language, parts: readonly Part[]): string | undefined {
  const { missing, outcome } = WORDS[locale], gone = parts.filter((part) => part.outcome !== "done");
  return gone.length ? `${missing}: ${gone.map((part) => `${line(part.role)} (${outcome[part.outcome].toLocaleLowerCase(locale)})`).join(", ")}` : undefined;
}

/** For the notes of the Task, where nothing is cut. */
const wholeAnswer = (locale: Language, parts: readonly Part[]) =>
  [...parts.flatMap(({ number, role, by, result }) => result === undefined ? [] : [`### ${number}. ${line(role)} · ${by}\n\n${result.trim()}`]), missingLine(locale, parts)].filter(Boolean).join("\n\n");

/** One answer that no model wrote. What a worker returned stands as a quotation, so it never looks like words of Solum. */
function plainAnswer(locale: Language, title: string, parts: readonly Part[], why: TaskAnswerWhy | undefined): string {
  const words = WORDS[locale], done = parts.filter(({ outcome }) => outcome === "done").length;
  return [
    words.head(line(title), done, parts.length) + (why ? " " + [words.none, words.why[why]].filter(Boolean).join(" ") : ""),
    ...parts.map(({ number, role, by, outcome, result }) => {
      const cut = result !== undefined && result.length > PLAIN_CHARS;
      return `**${number}. ${line(role)}** · ${by} · ${words.outcome[outcome]}${cut ? ` ${words.cut}` : ""}${result === undefined ? "" : "\n\n" + (cut ? result.slice(0, PLAIN_CHARS).replace(/[\uD800-\uDBFF]$/, "") + "…" : result).split(/\r?\n/).map((text) => `> ${text}`).join("\n")}`;
    }),
    words.rest,
  ].join("\n\n");
}
