import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Language } from "../languages.js";

/** What the browser shows in the end. The app has nothing open there, so its catalogs are out of reach. */
const PAGES: Record<Language, { done: string; failed: string; unknown: string }> = {
  en: { done: "You are signed in. You can close this page and go back to Solum.", failed: "The sign-in did not work. Solum says why under Connections. You can close this page.", unknown: "Solum does not wait for this sign-in." },
  ko: { done: "로그인했습니다. 이 페이지를 닫고 Solum으로 돌아가십시오.", failed: "로그인하지 못했습니다. 이유는 Solum의 연결 화면에 있습니다. 이 페이지는 닫아도 됩니다.", unknown: "Solum이 기다리는 로그인이 아닙니다." },
  ja: { done: "サインインしました。このページを閉じて Solum に戻ってください。", failed: "サインインできませんでした。理由は Solum の「接続」画面にあります。このページは閉じてかまいません。", unknown: "Solum が待っているサインインではありません。" },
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
export async function waitForCallback(state: string, language: "system" | Language): Promise<Callback> {
  let take!: (answer: Awaited<Callback["answer"]>) => void, fail!: (reason: Error) => void, taken = false;
  const answer = new Promise<Awaited<Callback["answer"]>>((resolve, reject) => { take = resolve; fail = reject; });
  // It can be closed before anybody waits for it.
  answer.catch(() => undefined);
  const server = http.createServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, (req, res) => {
    const own = req.headers.host === `127.0.0.1:${port}` && req.method === "GET" && URL.canParse(`http://127.0.0.1${req.url}`);
    const { pathname, searchParams: back } = new URL(own ? `http://127.0.0.1${req.url}` : "http://127.0.0.1/");
    const first = /^\s*(en|ko|ja)\b/i.exec(req.headers["accept-language"] ?? "")?.[1]?.toLowerCase() as Language | undefined;
    const lang = language === "system" ? first ?? "en" : language;
    const page = (status: number, text: string) => res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", Connection: "close",
    }).end(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><title>Solum</title><p>${text}</p></html>`);
    if (!own || pathname !== "/callback") return void page(404, PAGES[lang].unknown);
    const given = back.getAll("state");
    if (taken || given.length !== 1 || given[0] !== state) return void page(400, PAGES[lang].unknown);
    taken = true;
    // Nobody else gets in from now on. This one still gets its page.
    server.close();
    take({ back, show: (worked) => { page(200, worked ? PAGES[lang].done : PAGES[lang].failed); } });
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
