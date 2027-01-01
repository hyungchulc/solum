import type { Language } from "../languages.js";

/** Fixed Home replies, also used to recognize earlier Task receipts without rewriting chats. */
export const TASK_AUTHORIZED: Record<Language, string> = {
  en: "Full access approved this Task. You can follow its progress below.",
  ko: "전체 접근 권한으로 이 작업을 승인했어. 아래에서 진행 상황을 볼 수 있어.",
  ja: "フルアクセスでこのタスクを承認しました。進捗は下で確認できます。",
  "zh-Hans": "已通过完全访问权限批准此任务。你可以在下方查看进度。",
  "zh-Hant": "已透過完整取用權限核准此任務。你可以在下方查看進度。",
  es: "El acceso completo autorizó esta tarea. Puedes seguir el progreso aquí abajo.",
  "pt-BR": "O acesso total autorizou esta tarefa. Acompanhe o andamento abaixo.",
  fr: "L’accès complet a autorisé cette tâche. Suivez sa progression ci-dessous.",
  de: "Diese Aufgabe wurde mit Vollzugriff genehmigt. Den Fortschritt siehst du unten.",
  sv: "Uppgiften godkändes med full åtkomst. Följ arbetet nedan.",
};
export const TASK_PROPOSED: Record<Language, string> = {
  en: "Created a Task proposal. No workers have started. Review and approve the exact worker payloads and recipients before running it.",
  ko: "작업 제안을 Tasks에 만들었어. 아직 어떤 작업자도 시작하지 않았어. 실행하려면 정확한 작업 내용과 수신 대상을 검토하고 승인해야 해.",
  ja: "Tasks にタスクの提案を作成しました。ワーカーはまだ開始していません。実行するには、送信内容と送信先を確認して承認してください。",
  "zh-Hans": "已在 Tasks 中创建任务提议。还没有任何执行者开始工作。运行之前，请先查看并批准发送给每个执行者的确切内容和接收方。",
  "zh-Hant": "已在 Tasks 建立任務提案。目前還沒有任何執行者開始工作。執行之前，請先檢查並核准要送給每個執行者的確切內容和接收對象。",
  es: "Se creó una propuesta de tarea en Tasks. Todavía no ha empezado ningún agente auxiliar. Antes de ejecutarla, revisa y aprueba el contenido exacto y los destinatarios.",
  "pt-BR": "Criei uma proposta de tarefa em Tasks. Nenhum executor começou ainda. Antes de executar, revise e aprove o conteúdo exato e os destinatários.",
  fr: "Une proposition de tâche a été créée dans Tasks. Aucun exécutant n’a encore commencé. Avant de l’exécuter, vérifiez et approuvez le contenu exact et les destinataires.",
  de: "In Tasks gibt es jetzt einen Aufgabenvorschlag. Noch hat kein Worker angefangen. Prüfe und genehmige vor dem Ausführen die genauen Inhalte und Empfänger.",
  sv: "Nu finns ett uppgiftsförslag i Tasks. Ingen utförare har börjat än. Granska och godkänn exakt vad varje utförare får och vart det skickas innan du kör det.",
};
