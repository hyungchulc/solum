import { useCallback, useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { AiInstallState } from '../../../../packages/core/src/onboarding/install'
import { inEnglish } from '../../../../packages/core/src/texts'
import type { OnboardingConnections } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { Disclosure, errorMessage } from './ui'

type Installable = OnboardingConnections['clis'][number] & { install: NonNullable<OnboardingConnections['clis'][number]['install']> }
const isBusy = (state?: AiInstallState | null) => !!state && !['installed', 'done', 'failed', 'stopped'].includes(state.step)
/** Whose account it needs, for the ones that Solum can install. */
const accounts: Record<AiInstallState['id'], MessageKey> = {
  claude: 'You sign in with your Claude account. The free plan does not include Claude Code.',
  codex: 'You sign in with your ChatGPT account.',
  agy: 'It is what Solum calls Gemini. You sign in with your Google account.',
  opencode: 'Its free models need no account.',
  grok: 'Solum sends nothing to it yet.',
  'cursor-agent': 'Solum sends nothing to it yet. Its page can lead to Grok Build now, which can have the same command.',
}

/** Fetches an AI from its maker after a press on a button that names it, and goes on to its sign-in. `ready` gets the one that can be used then, or that is only here and `unasked`. */
export function ConnectAi({ clis, checked, shown, ready, onBusy }: {
  clis: OnboardingConnections['clis']; checked: boolean
  /** False on another step, where only what is going on is shown. */
  shown: boolean
  ready: (id: string, unasked?: boolean) => void; onBusy: (busy: boolean) => void
}) {
  const { t, locale } = useI18n(), api = useApi()
  const [state, setState] = useState<AiInstallState | null>(null), [failure, setFailure] = useState('')
  const alive = useRef(true), told = useRef(ready), bound = useRef(api)
  const busy = isBusy(state), seen = useRef(new Map<string, Installable['install']>()), products = seen.current
  // One that is here now can be listed by its models instead, as OpenCode is, and what is said about it still needs its name.
  for (const cli of clis) if (cli.install) products.set(cli.id, cli.install)
  /** What was begun last from this window is a sign-in, and what is shown now. */
  const signing = useRef(false), last = useRef(state)
  last.current = state
  told.current = id => ready(id, products.get(id)?.unasked)
  const take = useCallback((next: AiInstallState | null, mine = true) => {
    if (!alive.current) return
    setState(next)
    if (mine && next?.step === 'done') told.current(next.id)
  }, [])
  useEffect(() => {
    alive.current = true
    // What was shown for another workspace is not this one's: read its own state, and only follow one that is under way.
    const changed = bound.current !== api
    bound.current = api
    let live = true
    if (changed) { setState(null); setFailure('') }
    // One can be under way already, such as when the window was opened again.
    api.installState().then(({ install }) => {
      if (!live || !alive.current) return
      if (isBusy(install)) take(install)
      else if (changed) setState(null)
    }).catch(() => undefined)
    return () => { live = false; alive.current = false }
  }, [api, take])
  useEffect(() => onBusy(busy), [busy, onBusy])
  useEffect(() => {
    if (!busy) return
    let live = true
    const timer = setInterval(() => void api.installState().then(({ install }) => { if (live) take(install) }).catch(() => undefined), 1000)
    return () => { live = false; clearInterval(timer) }
  }, [api, busy, take])
  const act = async (ask: () => Promise<{ install: AiInstallState | null }>) => {
    setFailure('')
    try {
      const { install } = await ask()
      // The answer can come when the window is gone.
      if (!alive.current && signing.current && isBusy(install)) await api.stopInstall()
      take(install)
    } catch (error) { if (alive.current) setFailure(errorMessage(error)) }
  }
  /** Installed by a press in this window. The browser opens only while the window is still there for it. */
  const next = useRef<{ run?: string }>(undefined)
  const signIn = (id: string, after?: string) => { signing.current = true; void act(() => api.signInAi(id, after)) }
  const start = (id: string) => {
    signing.current = false
    const mine: { run?: string } = next.current = {}
    void act(async () => { const { install } = await api.installAi(id); mine.run = install.run; return { install } })
  }
  // At once, and not with the answer: another one can say meanwhile that it is installed.
  const stop = () => { next.current = undefined; void act(api.stopInstall) }
  useEffect(() => {
    if (state?.step === 'failed' || state?.step === 'stopped') next.current = undefined
    const mine = next.current
    if (state?.step !== 'installed' || !mine || mine.run !== state.run) return
    // Not from behind: when somebody is in another app meanwhile, the browser waits until they look at this window again.
    const go = () => { if (document.visibilityState !== 'visible' || next.current !== mine) return; next.current = undefined; signIn(state.id, state.run) }
    go(); document.addEventListener('visibilitychange', go)
    return () => document.removeEventListener('visibilitychange', go)
  }, [state, api])
  // What was begun for another workspace is not gone on with in this one.
  useEffect(() => () => { next.current = undefined }, [api])
  // A sign-in ends with the window that shows it, with all that it has started. An installation goes on, and so does the sign-in of one more account, which belongs to Settings.
  useEffect(() => () => { if (isBusy(last.current) && !last.current!.account && (signing.current || last.current!.step === 'sign_in')) void bound.current.stopInstall().catch(() => undefined) }, [])
  const install = state && products.get(state.id), names = install ? { product: install.product, maker: install.maker } : undefined
  const missing = clis.filter((cli): cli is Installable => !!cli.install && (!cli.installed || cli.install.script || checked && cli.signedIn === false && !!cli.install.signIn))
  const steps: Record<AiInstallState['step'], MessageKey> = {
    download: 'Getting {product} from {maker}…', install: 'Installing {product}… This can take a few minutes.', check: 'Checking {product}…',
    sign_in: 'Finish the sign-in in your browser. Solum goes on by itself.', installed: '{product} is installed.', done: '{product} is ready.', failed: '{product} is not ready yet.', stopped: 'Stopped. What was installed by then stays.',
  }
  const row = ({ id, installed, install: { product, maker, from, page, elsewhere, script } }: Installable) => <div key={id} className="flex flex-wrap items-center gap-3 py-2">
    <div className="min-w-0 flex-1"><strong>{product}</strong>
      <p className="muted">{script ? from ? t('It is here only as a script, such as from npm, and on Windows Solum cannot start that yet. The program itself can stand beside it.') : t('{product} is here only as a script, such as from npm, and on Windows Solum cannot start that yet. {maker} shows how to get the program itself.', { product, maker }) : elsewhere && t('It is on this computer from elsewhere, so Solum has not checked who made it.')} {(!installed || script && from) && (from ? t('From {maker}, at {from}. It goes into your own folder.', { maker, from }) : t('{maker} shows how to install it. After that, it is found here.', { maker }))} {t(accounts[id as AiInstallState['id']])}</p></div>
    {installed && !script ? <button type="button" className="btn" disabled={busy} onClick={() => signIn(id)}>{t('Sign in to {product}', { product })}</button>
      : from ? <button type="button" className="btn" disabled={busy} onClick={() => start(id)}>{t('Install {product}', { product })}</button>
      : <a className="btn" href={page} target="_blank" rel="noreferrer">{t('Get {product}', { product })}</a>}
  </div>
  const rows = missing.filter(cli => !cli.install.unasked).map(row), unasked = missing.filter(cli => cli.install.unasked).map(row)
  const all = <>{rows}{!!unasked.length && <Disclosure title={t('Others that Solum does not use yet')}>{unasked}</Disclosure>}</>
  return <>
    {shown && !!missing.length && (clis.some(cli => cli.signedIn === true) ? <Disclosure title={t('Add another AI')}>{all}</Disclosure>
      : checked && <section aria-label={t('Connect an AI')}>{all}</section>)}
    {state && names && (shown || busy) && <div className="flex flex-wrap items-center gap-2" role={state.step === 'failed' ? 'alert' : 'status'}>
      {busy && <LoaderCircle className="animate-spin"/>}
      <span>{state.problem ? errorText(inEnglish(state.problem), state.problem, locale) : t(steps[state.step === 'done' && install!.unasked ? 'installed' : state.step], names)}</span>
      {busy && <button type="button" className="btn" onClick={stop}>{t('Stop')}</button>}
      {(state.step === 'failed' || state.step === 'stopped') && <button type="button" className="btn" onClick={() => state.installed && install!.signIn ? signIn(state.id) : start(state.id)}>{t('Try again')}</button>}
      {state.step === 'failed' && !state.installed && <a className="btn" href={install!.page} target="_blank" rel="noreferrer">{t('Get {product}', names)}</a>}
    </div>}
    {failure && <p role="alert">{failure}</p>}
  </>
}
