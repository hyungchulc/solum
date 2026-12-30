import { describe, expect, it } from "vitest";
import { beginning, htmlToText, mailText, QUOTE_LEFT_OUT, roomFromNewest, ThreadText, withoutMarkedQuotes } from "./mailText.js";

/** What is left of the last of these mails. */
const last = (...mails: string[]) => { const thread = new ThreadText(); return mails.map((mail) => thread.next(mail)).at(-1)!; };
const FIRST = "Hello all,\n\nThe meeting about the new office is on Tuesday at ten in the large room.\nPlease bring the plan with you.\n\nAnn", OUT = QUOTE_LEFT_OUT;
const quoted = (text: string) => text.split("\n").map((line) => `> ${line}`).join("\n");

describe("which part of a mail is read", () => {
  const long = "<p>Your order has been sent and will be with you on Friday between nine and eleven.</p>".repeat(5);
  it("is the plain one, unless there is nothing or next to nothing in it", () => {
    for (const plain of ["", "\r\n \r\n", "\u200b\u034f\u00a0\n", "Your mail program does not show HTML.", "To view this email, please use an HTML compatible email viewer!", "이 메일은 HTML을 지원하는 프로그램에서 볼 수 있습니다.", "このメールは HTML 表示に対応したソフトでご覧ください。", "Dear customer,"]) expect([plain, mailText({ plain, html: long })]).toEqual([plain, htmlToText(long)]);
    expect(mailText({ plain: "Please enable HTML to view this.", html: "<b>Code 123</b>" })).toBe("Code 123");
    expect(mailText({ plain: "Same words here", html: "<p>Same words here</p>" })).toBe("Same words here");
    // Somebody writes about HTML.
    expect(mailText({ plain: "The client cannot show HTML :(", html: "<p>The client cannot show HTML :(</p>" })).toBe("The client cannot show HTML :(");
    // Only the HTML has the quote. The own words are the same.
    expect(mailText({ plain: "Yes, fine.", html: `<div>Yes, fine.</div><blockquote>${long}</blockquote>` })).toBe("Yes, fine.");
    expect([mailText({ plain: "👍", html: "<p>👍</p>" }), mailText({ html: "<p>Hi</p>" }), mailText({ plain: " \n", html: "<img src=x>" }), mailText({})]).toEqual(["👍", "Hi", "", ""]);
  });
});

describe("HTML of a mail as text", () => {
  it("has lines, cells and quotes, and nothing of what is not shown", () => {
    expect(htmlToText("<title>T</title><p>One\n  two<br>three</p><table><tr><td>a</td><td>b</td></tr></table><blockquote>Said<blockquote>before</blockquote></blockquote><pre>x\ny</pre><script>alert(1)</script>")).toBe("One two\nthree\n\na b\n\n> Said\n>\n> > before\n\nx\ny");
  });

  it("takes time in line with its length, and does not grow", () => {
    const before = Date.now(), size = 1_000_000;
    for (const html of ["<blockquote>".repeat(size / 12) + "x", "<br>".repeat(size / 4), " ".repeat(size) + "x", "<div>".repeat(size / 5), "<a \"".repeat(size / 4), `${"<blockquote>".repeat(90)}${"a<br>".repeat(size / 5)}`]) expect(htmlToText(html).length).toBeLessThan(size * 6);
    for (const text of [" ".repeat(size) + "x", "> \n".repeat(size / 3), "On 1 wrote\n".repeat(size / 11), "From: a\n".repeat(size / 8), "-----Original Message-----\nabc\n".repeat(size / 30), `On ${"1 ".repeat(size / 2)}wrote:`]) { mailText({ plain: text }); last(FIRST, text, text); }
    expect(Date.now() - before).toBeLessThan(15_000);
  });
});

describe("what a mail quotes of an earlier one", () => {
  it.each([
    ["Gmail", "On Tue, Dec 29, 2026 at 3:00 PM Ann <ann@example.com> wrote:"], ["Gmail, on two lines", "On Tue, Dec 29, 2026 at 3:00 PM Ann Example Longname\n<ann@example.com> wrote:"],
    ["Korean", "2026년 12월 29일 (화) 오후 3:00, Ann <ann@example.com>님이 작성:"], ["Korean Apple Mail", "2026. 12. 29. 오후 3:00, Ann <ann@example.com> 작성:"], ["Japanese", "2026年12月29日(火) 15:00 Ann <ann@example.com>:"], ["Japanese Apple Mail", "2026/12/29 15:00、Ann <ann@example.com>のメール："],
    ["German", "Am Di., 29. Dez. 2026 um 15:00 Uhr schrieb Ann <ann@example.com>:"], ["French", "Le mar. 29 déc. 2026 à 15:00, Ann <ann@example.com> a écrit :"], ["Spanish", "El mar, 29 dic 2026 a las 15:00, Ann (<ann@example.com>) escribió:"], ["none", ""],
  ])("goes with the line above it: %s", (_, above) => {
    expect(last(FIRST, `Fine for me.\n\n${above}\n\n${quoted(FIRST)}\n\nBo`)).toBe(`Fine for me.\n\n${OUT}\n\nBo`);
    // The lines have another width now.
    expect(last(FIRST, `Fine.\n${above}\n> Hello all, The meeting about the new\n> office is on Tuesday at ten\n> in the large room.`)).toBe(`Fine.\n\n${OUT}`);
  });

  it("leaves the own words between quotes", () => {
    expect(last(FIRST, `Hi,\n\nOn Tue, Dec 29, 2026, Ann wrote:\n> The meeting about the new office is on Tuesday at ten in the large room.\n\nCan we make it eleven?\n\n> Please bring the plan with you.\n\nI will.\nBo`)).toBe(`Hi,\n\n${OUT}\n\nCan we make it eleven?\n\n${OUT}\n\nI will.\nBo`);
  });

  it.each([
    ["-----Original Message-----\nFrom: Ann <ann@example.com>\nSent: Tuesday, December 29, 2026 3:00 PM\nTo: Bo; Cy\nSubject: Office"], ["________________________________\nFrom: Ann <ann@example.com>\nSent: Tuesday\nTo: Bo\nSubject: Office"], ["*From:* Ann\n\n*Sent:* Tuesday\n\n*To:* Bo\n\n*Subject:* Office"],
    ["보낸 사람: Ann <ann@example.com>\n보낸 날짜: 2026년 12월 29일 화요일 오후 3:00\n받는 사람: Bo\n제목: 사무실"], ["差出人: Ann\n送信日時: 2026年12月29日 15:00\n宛先: Bo\n件名: Office"], ["Von: Ann\nGesendet: Dienstag, 29. Dezember 2026\nAn: Bo\nBetreff: Büro"], ["De : Ann\nEnvoyé : mardi 29 décembre 2026\nÀ : Bo\nObjet : Bureau"],
    ["-----Original Message-----"], ["On Tue, Dec 29, 2026 Ann <ann@example.com> wrote:"],
  ])("goes too when only a head stands above it, and answers in between stay: %#", (head) => {
    expect(last(FIRST, `Fine for me.\n\n${head}\n\n${FIRST}`)).toBe(`Fine for me.\n\n${OUT}`);
    expect(last(FIRST, `See below.\n\n${head}\n\nHello all,\n\nThe meeting about the new office is on Tuesday at ten in the large room.\nYes.\nI would rather have it on Wednesday.\nPlease bring the plan with you.\n\nAnn`)).toBe(`See below.\n\n${OUT}\n\nYes.\nI would rather have it on Wednesday.\n\n${OUT}`);
  });

  it("goes from the HTML of Gmail as well", () => {
    const reply = htmlToText(`<div dir="ltr">Fine for me.</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Tue, Dec 29, 2026 at 3:00 PM Ann &lt;<a href="mailto:ann@example.com">ann@example.com</a>&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0">Hello all,<br><br>The meeting about the new office is on <b>Tuesday</b> at ten in the large room.<br>Please bring the plan with you.</blockquote></div>`);
    expect(last(FIRST, reply)).toBe(`Fine for me.\n\n${OUT}`);
  });

  it("stays when the mail that it is from is not in the thread, or when it is not certain", () => {
    const other = "The rent for the new office is four thousand a month, and we have to say yes by Friday.", mails = [
      `Fine.\n\nOn Tue, Dec 29, 2026, Cy wrote:\n${quoted(other)}`, `Fine.\n\n-----Original Message-----\nFrom: Cy\nSent: Monday\nTo: Ann\nSubject: Rent\n\n${other}`,
      // Forwarded, and so meant to be read.
      `For you.\n\n---------- Forwarded message ---------\nFrom: Cy <cy@example.com>\nDate: Mon, Dec 28, 2026\nSubject: Rent\nTo: Ann\n\n${other}`,
      "From: here on we say\nTo: them that it is over\nAnn", "I have asked, and on Tuesday 3 people wrote:\nyes, no, and maybe.", "a > b\n\n> 5 people came", "2026-12-29:\nWe talked for an hour.", "On page 3 Ann wrote:\nsomething else that nobody knows",
    ];
    for (const mail of mails) { expect(last(FIRST, mail)).toBe(mail); expect(last(mail)).toBe(mail); }
    // The next one quotes that, and now it is there already.
    expect(last(FIRST, mails[0]!, `Good.\n\nOn Wed, Dec 30, 2026, Bo wrote:\n${quoted(mails[0]!)}`)).toBe(`Good.\n\n${OUT}`);
    // The same words without any sign of a quote are said again.
    expect(last(FIRST, `As I said:\nPlease bring the plan with you.\nAnn`)).toBe(`As I said:\nPlease bring the plan with you.\nAnn`);
  });

  it("goes by its signs alone where there is no thread to look at", () => {
    expect(withoutMarkedQuotes(`Fine.\n\nOn Tue, Dec 29, 2026, Cy wrote:\n> what?\n\nThis.\n\n-----Original Message-----\nHello`)).toBe(`Fine.\n\n${OUT}\n\nThis.\n\n-----Original Message-----\nHello`);
  });
});

it("gives out the room from the newest back, and cuts no letter in two", () => {
  expect(roomFromNewest([5000, 100, 5000, 5000], 9000, (index) => (index ? 4000 : 5000))).toEqual([0, 0, 4000, 5000]);
  expect(roomFromNewest([5000, 100, 3000], 4000, () => 4000)).toEqual([900, 100, 3000]);
  expect([roomFromNewest([], 10, () => 1), beginning("a😀b", 2), beginning("a😀b", 3), beginning("ab", 2), beginning("😀", 0)]).toEqual([[], "a", "a😀", "ab", ""]);
});
