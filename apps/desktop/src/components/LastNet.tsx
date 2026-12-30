import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keptWords } from '../faults'
import { isNativeCaptureWindow, nativeQuickCapture } from '../nativeQuickCapture'
import { isNativeTimelineWindow, nativeTimelineWindow } from '../nativeTimelineWindow'
import { Boundary, ShortReport, type Failure } from './Boundary'

/** They do not come from the catalogs, which may be what failed or may not be loaded. A language that is not here gets English. */
export const lastTexts = {
  en: { sentence: 'Something went wrong, so this window has to be loaded again.', reload: 'Reload', report: 'Report a problem', close: 'Close', copy: 'Copy', copied: 'Copied',
    hint: 'Copy this and give it to whoever helps you. Solum sends it nowhere.', words: 'What you were writing when something went wrong:' },
  ko: { sentence: '문제가 생겨서 이 창을 다시 불러와야 합니다.', reload: '다시 불러오기', report: '문제 신고', close: '닫기', copy: '복사', copied: '복사됨',
    hint: '복사해서 도와주는 사람에게 전하세요. Solum은 어디에도 보내지 않습니다.', words: '문제가 생겼을 때 쓰고 있던 내용:' },
  ja: { sentence: '問題が起きたため、このウィンドウを読み込み直す必要があります。', reload: '再読み込み', report: '問題を報告', close: '閉じる', copy: 'コピー', copied: 'コピーしました',
    hint: 'これをコピーして、手伝ってくれる人に渡してください。Solum はどこにも送信しません。', words: '問題が起きたときに書いていた内容:' },
}

function Copyable({ text, texts }: { text: string; texts: typeof lastTexts.en }) {
  const [copied, setCopied] = useState(false)
  const shown = useRef<HTMLPreElement>(null)
  return <div className="space-y-2 text-start"><pre ref={shown} className="report-text" tabIndex={0}>{text}</pre>
    {/* When it cannot be copied, it is selected, so that the keys can do it. */}
    <button type="button" className="btn" onClick={async () => { try { await navigator.clipboard.writeText(text); setCopied(true) } catch { getSelection()?.selectAllChildren(shown.current!) } }}>{copied ? texts.copied : texts.copy}</button></div>
}

function Last({ fault, words, reload }: Failure & { reload: () => void }) {
  const texts = lastTexts[document.documentElement.lang as keyof typeof lastTexts] ?? lastTexts.en
  const sentence = useRef<HTMLParagraphElement>(null)
  const [report, setReport] = useState(false)
  // With what a part has kept before, because nothing is left after the window is loaded again.
  const [before] = useState(keptWords.get)
  const written = [...new Set([...before.map(({ text }) => text), ...words])]
  // The small windows have no frame, so without this nobody could close them.
  const close = isNativeTimelineWindow() ? nativeTimelineWindow.close : isNativeCaptureWindow() ? nativeQuickCapture.hide : undefined
  useEffect(() => {
    sentence.current?.focus()
    // It stays hidden until it says that it is ready.
    if (isNativeTimelineWindow()) void nativeTimelineWindow.ready(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light').catch(() => {})
  }, [])
  return <main className="loading-screen">
    <p ref={sentence} tabIndex={-1} role="alert">{texts.sentence}</p>
    <div className="flex flex-wrap justify-center gap-2">
      <button type="button" className="btn primary" onClick={reload}>{texts.reload}</button>
      <button type="button" className="btn" onClick={() => setReport(true)}>{texts.report}</button>
      {close && <button type="button" className="btn" onClick={() => void close().catch(() => {})}>{texts.close}</button>}
    </div>
    {report && <ShortReport fault={fault} hint={texts.hint}>{text => <Copyable text={text} texts={texts}/>}</ShortReport>}
    {!!written.length && <div className="space-y-2"><p className="muted">{texts.words}</p>{written.map(text => <Copyable key={text} text={text} texts={texts}/>)}</div>}
  </main>
}

/** Around the whole window, for what no part has caught. It needs no workspace, no settings and no catalog. */
export function LastNet({ children, reload = () => location.reload() }: { children: ReactNode; reload?: () => void }) {
  return <Boundary failure={failure => <Last {...failure} reload={reload}/>}>{children}</Boundary>
}
