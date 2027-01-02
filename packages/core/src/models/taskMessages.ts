import type { Language } from "../languages.js";

/** Fixed replies of Home. A chat keeps them as they were said, and the app finds them here to show them in the language of now. */
export const TASK_STARTED: Record<Language, string> = {
  en: "On it. The answer comes here as soon as it is ready.",
  ko: "바로 시작했어요. 결과가 나오면 여기에 알려 드릴게요.",
  ja: "始めました。結果が出たら、ここでお知らせします。",
  "zh-Hans": "已经开始了。有结果后会发在这里。",
  "zh-Hant": "已經開始了。有結果後會發在這裡。",
  es: "Ya está en marcha. La respuesta llegará aquí en cuanto esté lista.",
  "pt-BR": "Já está em andamento. A resposta chega aqui assim que estiver pronta.",
  fr: "C’est lancé. La réponse arrivera ici dès qu’elle sera prête.",
  de: "Läuft. Die Antwort kommt hier, sobald sie fertig ist.",
  sv: "Det är igång. Svaret kommer här så snart det är klart.",
};
export const TASK_NOT_STARTED: Record<Language, string> = {
  en: "This could not start yet. The reason is below.",
  ko: "아직 시작하지 못했어요. 이유는 아래에 있어요.",
  ja: "まだ始められませんでした。理由は下にあります。",
  "zh-Hans": "现在还不能开始，原因见下方。",
  "zh-Hant": "現在還不能開始，原因請見下方。",
  es: "Todavía no ha podido empezar. El motivo está abajo.",
  "pt-BR": "Ainda não deu para começar. O motivo está abaixo.",
  fr: "Cela n’a pas encore pu commencer. La raison est ci-dessous.",
  de: "Das konnte noch nicht anfangen. Der Grund steht unten.",
  sv: "Det kunde inte börja än. Orsaken står nedanför.",
};
/** What older versions said: a Task needed a yes of its own then. */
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
export const TASK_TEXTS: readonly Record<Language, string>[] = [TASK_STARTED, TASK_NOT_STARTED, TASK_AUTHORIZED, TASK_PROPOSED];

/** A current fact still needs a source, and no web search ran for this request. */
export const HOME_WEB_REQUIRED: Record<Language, string> = {
  en: "I couldn’t verify the latest information. Try again with web search enabled or share the current source text.",
  ko: "최신 정보를 확인하려면 웹 검색이 필요해. 웹 검색을 켜고 다시 요청하거나 최신 자료를 붙여 넣어 줘.",
  ja: "最新情報を確認するにはウェブ検索が必要です。ウェブ検索をオンにしてもう一度試すか、最新の資料を貼り付けてください。",
  "zh-Hans": "我需要搜索网页才能核实最新信息。请开启网页搜索后重试，或粘贴最新资料。",
  "zh-Hant": "我需要搜尋網頁才能核實最新資訊。請開啟網頁搜尋後再試，或貼上最新資料。",
  es: "Necesito buscar en la web para verificar la información actual. Activa la búsqueda web y vuelve a intentarlo o pega aquí el texto actualizado.",
  "pt-BR": "Preciso pesquisar na web para verificar as informações atuais. Ative a pesquisa na web e tente de novo ou cole o texto atualizado aqui.",
  fr: "J’ai besoin d’une recherche web pour vérifier les dernières informations. Active la recherche web et réessaie, ou colle ici le texte à jour.",
  de: "Um aktuelle Angaben zu prüfen, brauche ich eine Websuche. Aktiviere die Websuche und frag noch einmal oder füge den aktuellen Text hier ein.",
  sv: "Jag behöver söka på webben för att kontrollera de senaste uppgifterna. Slå på webbsökning och försök igen eller klistra in aktuell information här.",
};
