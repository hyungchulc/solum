import { useCallback, useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { AiInstallState } from '../../../../packages/core/src/onboarding/install'
import { inEnglish } from '../../../../packages/core/src/texts'
import type { OnboardingConnections } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { useApi } from '../workspace'
import { Disclosure, errorMessage } from './ui'

export type Installable = OnboardingConnections['clis'][number] & { install: NonNullable<OnboardingConnections['clis'][number]['install']> }
const isBusy = (state?: AiInstallState | null) => !!state && !['installed', 'done', 'failed', 'stopped'].includes(state.step)
/** Whose account it needs, for the ones that Solum can install. */
const accounts: Record<AiInstallState['id'], MessageKey> = {
  claude: 'You sign in with your Claude account. The free plan does not include Claude Code.',
  codex: 'You sign in with your ChatGPT account.',
  agy: 'You sign in with your Google account.',
  opencode: 'Its free models need no account.',
  grok: 'You sign in with your xAI account.',
  'cursor-agent': 'Solum sends nothing to it yet. Its page can lead to Grok Build now, which can have the same command.',
}

export function useAiInstallation(clis: OnboardingConnections['clis'], finished: (state: AiInstallState, signedIn: boolean) => void, continueToSignIn: boolean, showFeedback = true) {
  const { t, locale } = useI18n(), api = useApi()
  const [state, setState] = useState<AiInstallState | null>(null), [failure, setFailure] = useState('')
  const alive = useRef(true), told = useRef(finished), bound = useRef(api)
  const pending = useRef(false), [starting, setStarting] = useState(false)
  const busy = isBusy(state), seen = useRef(new Map<string, Installable['install']>()), products = seen.current
  // One that is here now can be listed by its models instead, as OpenCode is, and what is said about it still needs its name.
  for (const cli of clis) if (cli.install) products.set(cli.id, cli.install)
  /** What was begun last from this window is a sign-in, and what is shown now. */
  const signing = useRef<string>(undefined), observedLogin = useRef<string>(undefined), last = useRef(state)
  last.current = state
  told.current = finished
  const take = useCallback((next: AiInstallState | null, mine = true) => {
    if (!alive.current) return
    if (next?.step === 'sign_in' && !next.account) observedLogin.current = next.run
    setState(next)
    if (mine && next && !next.account && (next.step === 'done' || (!continueToSignIn && next.step === 'installed'))) told.current(next, signing.current === next.run || observedLogin.current === next.run)
  }, [continueToSignIn])
  useEffect(() => {
    alive.current = true
    // What was shown for another workspace is not this one's: read its own state, and only follow one that is under way.
    const changed = bound.current !== api
    bound.current = api
    let live = true
    if (changed) { setState(null); setFailure(''); signing.current = undefined; observedLogin.current = undefined }
    // One can be under way already, such as when the window was opened again.
    api.installState().then(({ install }) => {
      if (!live || !alive.current) return
      if (isBusy(install)) take(install)
      else if (changed) setState(null)
    }).catch(() => undefined)
    return () => { live = false; alive.current = false }
  }, [api, take])
  useEffect(() => {
    if (!busy) return
    let live = true
    let pending = false
    const timer = setInterval(() => {
      if (pending) return
      pending = true
      void api.installState().then(({ install }) => {
        if (live) take(install)
      }).catch(error => { if (live) setFailure(errorMessage(error)) }).finally(() => { pending = false })
    }, 1000)
    return () => { live = false; clearInterval(timer) }
  }, [api, busy, take])
  const act = async (ask: () => Promise<{ install: AiInstallState | null }>, startingProgram = false) => {
    if (startingProgram && pending.current) return
    if (startingProgram) { pending.current = true; setStarting(true) }
    setFailure('')
    try {
      const { install } = await ask()
      // The answer can come when the window is gone.
      if (!alive.current || bound.current !== api) {
        if (install && signing.current === install.run && isBusy(install)) await api.stopInstall()
        return
      }
      take(install)
    } catch (error) { if (alive.current && bound.current === api) setFailure(errorMessage(error)) }
    finally { if (startingProgram) { pending.current = false; if (alive.current) setStarting(false) } }
  }
  /** Installed by a press in this window. The browser opens only while the window is still there for it. */
  const next = useRef<{ run?: string }>(undefined)
  const signIn = (id: string, after?: string) => void act(async () => {
    const answer = await api.signInAi(id, after)
    signing.current = answer.install.run
    return answer
  }, true)
  const start = (id: string) => {
    if (pending.current) return
    signing.current = undefined
    const mine: { run?: string } = {}
    next.current = continueToSignIn ? mine : undefined
    void act(async () => { const { install } = await api.installAi(id); mine.run = install.run; return { install } }, true)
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
  useEffect(() => () => { if (isBusy(last.current) && !last.current!.account && signing.current === last.current!.run) void bound.current.stopInstall().catch(() => undefined) }, [])
  const install = state && products.get(state.id), names = install ? { product: install.product, maker: install.maker } : undefined
  const loginRun = !!state && !state.account && (signing.current === state.run || observedLogin.current === state.run)
  const retrySignIn = loginRun || state?.installed && install?.signIn
  const steps: Record<AiInstallState['step'], MessageKey> = {
    download: 'Getting {product} from {maker}…', install: 'Installing {product}… This can take a few minutes.', check: 'Checking {product}…',
    sign_in: 'Finish the sign-in in your browser. Solum goes on by itself.', installed: '{product} is installed.', done: '{product} is ready.', failed: '{product} is not ready yet.', stopped: 'Stopped. What was installed by then stays.',
  }
  const feedback = <>
    {state && names && (showFeedback || busy) && <div className="flex flex-wrap items-center gap-2" role={state.step === 'failed' ? 'alert' : 'status'}>
      {busy && <LoaderCircle className="animate-spin"/>}
      <span>{state.problem ? errorText(inEnglish(state.problem), state.problem, locale) : t(steps[state.step === 'done' && !loginRun ? 'installed' : state.step], names)}</span>
      {busy && !state.account && <button type="button" className="btn" onClick={stop}>{t('Stop')}</button>}
      {!state.account && (state.step === 'failed' || state.step === 'stopped') && (retrySignIn || install!.from) && <button type="button" className="btn" onClick={() => retrySignIn ? signIn(state.id) : start(state.id)}>{t('Try again')}</button>}
      {state.step === 'failed' && !state.installed && <a className="btn" href={install!.page} target="_blank" rel="noreferrer">{t('Get {product}', names)}</a>}
    </div>}
    {failure && <p role="alert">{failure}</p>}
  </>
  return { busy: busy || starting, start, signIn, feedback, state, loginRun }
}

type InstallActions = Pick<ReturnType<typeof useAiInstallation>, 'busy' | 'signIn' | 'start'>
export function InstallAction({ id, installed, install, actions, compact }: Pick<Installable,'id'|'installed'|'install'> & { actions: InstallActions; compact?: boolean }) {
  const { t } = useI18n()
  const { product, page, from } = install
  if (installed) return install.signIn
    ? <button type="button" className="btn" disabled={actions.busy} aria-label={compact ? t('Sign in to {product}', { product }) : undefined} onClick={() => actions.signIn(id)}>{compact ? t('Sign in') : t('Sign in to {product}', { product })}</button>
    : null
  return from ? <button type="button" className="btn" disabled={actions.busy} onClick={() => actions.start(id)}>{t('Install {product}', { product })}</button>
    : <a className="btn" href={page} target="_blank" rel="noreferrer">{t('Get {product}', { product })}</a>
}

/** Fetches an AI from its maker after a press on a button that names it, and goes on to its sign-in. `ready` gets the one that can be used then, or that is only here and `unasked`. */
export function ConnectAi({ clis, checked, shown, ready, onBusy }: {
  clis: OnboardingConnections['clis']; checked: boolean
  /** False on another step, where only what is going on is shown. */
  shown: boolean
  ready: (id: string, unasked?: boolean) => void; onBusy: (busy: boolean) => void
}) {
  const { t } = useI18n()
  const actions = useAiInstallation(clis, (state, signedIn) => ready(state.id, !signedIn || clis.find(cli => cli.id === state.id)?.install?.unasked), true, shown)
  useEffect(() => onBusy(actions.busy), [actions.busy, onBusy])
  const missing = clis.filter((cli): cli is Installable => !!cli.install && (!cli.installed || checked && cli.signedIn === false && !!cli.install.signIn))
  const row = ({ id, installed, install }: Installable) => {
    const { product, maker, from, elsewhere } = install
    return <div key={id} className="ai-program">
      <div className="ai-program-summary"><strong>{product}</strong>
        <span className="ai-program-actions"><InstallAction {...{id,installed,install,actions}}/></span>
      </div>
      <Disclosure title={t(installed && elsewhere ? 'Publisher unverified' : 'Program details')}>
        {installed && elsewhere && <p>{t('It is on this computer from elsewhere, so Solum has not checked who made it.')}</p>}
        {!installed && <p>{from ? t('From {maker}, at {from}. It goes into your own folder.', { maker, from }) : t('{maker} shows how to install it. After that, it is found here.', { maker })}</p>}
        <p>{t(accounts[id === 'cursor-agent' && !install.unasked ? 'grok' : id as AiInstallState['id']])}</p>
      </Disclosure>
    </div>
  }
  const here = missing.filter(cli => cli.installed && !cli.install.unasked)
  const candidates = missing.filter(cli => !cli.installed && !cli.install.unasked)
  const unasked = missing.filter(cli => cli.install.unasked)
  const add = <>{candidates.map(row)}{!!unasked.length && <Disclosure title={t('Others that Solum does not use yet')}>{unasked.map(row)}</Disclosure>}</>
  return <>
    {shown && checked && !!missing.length && <>
      {!!here.length && <section aria-label={t('Connect an AI')}>{here.map(row)}</section>}
      {(candidates.length > 0 || unasked.length > 0) && (clis.some(cli => cli.installed) ? <Disclosure title={t('Add another AI')}>{add}</Disclosure>
        : <section aria-label={t('Connect an AI')}>{add}</section>)}
    </>}
    {actions.feedback}
  </>
}
