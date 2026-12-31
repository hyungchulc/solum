import http from "node:http";
import type { AddressInfo } from "node:net";
import { languageFor, type Language } from "../languages.js";

/** What the browser shows in the end. The app has nothing open there, so its catalogs are out of reach. */
const PAGES: Record<Language, { done: string; failed: string; unknown: string }> = {
  en: { done: "You are signed in. You can close this page and go back to Solum.", failed: "The sign-in did not work. Solum says why under Connections. You can close this page.", unknown: "Solum does not wait for this sign-in." },
  ko: { done: "로그인했습니다. 이 페이지를 닫고 Solum으로 돌아가십시오.", failed: "로그인하지 못했습니다. 이유는 Solum의 연결 화면에 있습니다. 이 페이지는 닫아도 됩니다.", unknown: "Solum이 기다리는 로그인이 아닙니다." },
  ja: { done: "サインインしました。このページを閉じて Solum に戻ってください。", failed: "サインインできませんでした。理由は Solum の「接続」画面にあります。このページは閉じてかまいません。", unknown: "Solum が待っているサインインではありません。" },
  "zh-Hans": { done: "你已登录。可以关闭此页面，回到 Solum。", failed: "登录没有成功。原因可以在 Solum 的“连接”里查看。可以关闭此页面。", unknown: "Solum 并没有在等待这次登录。" },
  "zh-Hant": { done: "你已登入。可以關閉這個頁面，回到 Solum。", failed: "登入沒有成功。原因可以在 Solum 的「連線」查看。可以關閉這個頁面。", unknown: "Solum 並沒有在等待這次登入。" },
  es: { done: "Has iniciado sesión. Puedes cerrar esta página y volver a Solum.", failed: "No se pudo iniciar sesión. Solum explica el motivo en Conexiones. Puedes cerrar esta página.", unknown: "Solum no espera este inicio de sesión." },
  "pt-BR": { done: "Você entrou na conta. Pode fechar esta página e voltar ao Solum.", failed: "O login não funcionou. O Solum explica o motivo em Conexões. Você pode fechar esta página.", unknown: "O Solum não está esperando este login." },
  fr: { done: "Vous êtes connecté. Vous pouvez fermer cette page et revenir à Solum.", failed: "La connexion au compte a échoué. Solum en donne la raison dans Connexions. Vous pouvez fermer cette page.", unknown: "Solum n’attend pas cette connexion." },
  de: { done: "Du bist angemeldet. Du kannst diese Seite schließen und zu Solum zurückkehren.", failed: "Die Anmeldung hat nicht geklappt. Den Grund zeigt Solum unter „Verbindungen“. Du kannst diese Seite schließen.", unknown: "Solum wartet nicht auf diese Anmeldung." },
  sv: { done: "Du är inloggad. Du kan stänga sidan och gå tillbaka till Solum.", failed: "Inloggningen fungerade inte. Solum visar varför under Anslutningar. Du kan stänga sidan.", unknown: "Solum väntar inte på den här inloggningen." },
};

/** The same for the file picker of Google Drive (#521): nobody signs in there, they choose files. */
const PICK_PAGES: typeof PAGES = {
  en: { done: "Your files are in Solum. You can close this page and go back to Solum.", failed: "No file was added. Solum says why under Connections. You can close this page.", unknown: "Solum does not wait for this answer." },
  ko: { done: "고른 파일을 Solum에 추가했습니다. 이 페이지를 닫고 Solum으로 돌아가십시오.", failed: "추가한 파일이 없습니다. 이유는 Solum의 연결 화면에 있습니다. 이 페이지는 닫아도 됩니다.", unknown: "Solum이 기다리는 응답이 아닙니다." },
  ja: { done: "選んだファイルを Solum に追加しました。このページを閉じて Solum に戻ってください。", failed: "ファイルは追加されませんでした。理由は Solum の「接続」画面にあります。このページは閉じてかまいません。", unknown: "Solum が待っている応答ではありません。" },
  "zh-Hans": { done: "所选文件已添加到 Solum。可以关闭此页面，回到 Solum。", failed: "没有添加任何文件。原因可以在 Solum 的“连接”里查看。可以关闭此页面。", unknown: "Solum 并没有在等待这个回应。" },
  "zh-Hant": { done: "選取的檔案已加入 Solum。可以關閉這個頁面，回到 Solum。", failed: "沒有加入任何檔案。原因可以在 Solum 的「連線」查看。可以關閉這個頁面。", unknown: "Solum 並沒有在等待這個回應。" },
  es: { done: "Tus archivos están en Solum. Puedes cerrar esta página y volver a Solum.", failed: "No se añadió ningún archivo. Solum explica el motivo en Conexiones. Puedes cerrar esta página.", unknown: "Solum no espera esta respuesta." },
  "pt-BR": { done: "Seus arquivos estão no Solum. Pode fechar esta página e voltar ao Solum.", failed: "Nenhum arquivo foi adicionado. O Solum explica o motivo em Conexões. Você pode fechar esta página.", unknown: "O Solum não está esperando esta resposta." },
  fr: { done: "Vos fichiers sont dans Solum. Vous pouvez fermer cette page et revenir à Solum.", failed: "Aucun fichier n’a été ajouté. Solum en donne la raison dans Connexions. Vous pouvez fermer cette page.", unknown: "Solum n’attend pas cette réponse." },
  de: { done: "Deine Dateien sind in Solum. Du kannst diese Seite schließen und zu Solum zurückkehren.", failed: "Es wurde keine Datei hinzugefügt. Den Grund zeigt Solum unter „Verbindungen“. Du kannst diese Seite schließen.", unknown: "Solum wartet nicht auf diese Antwort." },
  sv: { done: "Dina filer är i Solum. Du kan stänga sidan och gå tillbaka till Solum.", failed: "Ingen fil lades till. Solum visar varför under Anslutningar. Du kan stänga sidan.", unknown: "Solum väntar inte på det här svaret." },
};

export interface Callback {
  redirect: string;
  /** The one answer that counts. Its browser waits for `show`. Rejects with the reason of `close`. */
  answer: Promise<{ back: URLSearchParams; show(worked: boolean): void }>;
  close(reason: Error): void;
}

/**
 * Waits on this computer for the browser to come back from a sign-in, once. Only a request to exactly its address and path with the
 * `state` of this sign-in counts. Any other one, such as by a website that tries ports, is refused and changes nothing.
 */
export async function waitForCallback(state: string, language: "system" | Language, what: "sign-in" | "pick" = "sign-in"): Promise<Callback> {
  const pages = what === "pick" ? PICK_PAGES : PAGES;
  let take!: (answer: Awaited<Callback["answer"]>) => void, fail!: (reason: Error) => void, taken = false;
  const answer = new Promise<Awaited<Callback["answer"]>>((resolve, reject) => { take = resolve; fail = reject; });
  // It can be closed before anybody waits for it.
  answer.catch(() => undefined);
  const server = http.createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, (req, res) => {
    const own = req.headers.host === `127.0.0.1:${port}` && req.method === "GET" && URL.canParse(`http://127.0.0.1${req.url}`);
    const { pathname, searchParams: back } = new URL(own ? `http://127.0.0.1${req.url}` : "http://127.0.0.1/");
    const first = languageFor(/^\s*([a-z0-9-]+)/i.exec(req.headers["accept-language"] ?? "")?.[1] ?? "");
    const lang = language === "system" ? first ?? "en" : language;
    const page = (status: number, text: string) => res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", Connection: "close",
    }).end(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><title>Solum</title><p>${text}</p></html>`);
    if (!own || pathname !== "/callback") return void page(404, pages[lang].unknown);
    const given = back.getAll("state");
    if (taken || given.length !== 1 || given[0] !== state) return void page(400, pages[lang].unknown);
    taken = true;
    // Nobody else gets in from now on. This one still gets its page.
    server.close();
    take({ back, show: (worked) => { page(200, worked ? pages[lang].done : pages[lang].failed); } });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const { port } = server.address() as AddressInfo;
  // It keeps nothing running that wants to end.
  server.unref();
  return {
    redirect: `http://127.0.0.1:${port}/callback`, answer,
    close: (reason) => {
      fail(reason);
      server.close();
      // The one that came in time still gets its page.
      if (!taken) server.closeAllConnections();
    },
  };
}
