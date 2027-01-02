import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { AiInstallState } from '../../../../packages/core/src/onboarding/install'
import type { AiAccountsOf, AiOneLogin } from '../../../../packages/core/src/models/aiAccounts'
import type { AccountStatus } from '../../../../packages/core/src/models/accountStatus'
import { inEnglish } from '../../../../packages/core/src/texts'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { errorText } from '../i18n/said'
import { Group, Row } from './settingsParts'
import { StatusPill, errorMessage, useAction } from './ui'

const NAME_MAX = 40
const isBusy = (state?: AiInstallState | null) => !!state && !['installed', 'done', 'failed', 'stopped'].includes(state.step)

function NameForm({ label, value = '', submit, busy, save, close }: { label: string; value?: string; submit: string; busy: boolean; save: (name: string) => void; close: () => void }) {
  const { t } = useI18n(), [name, setName] = useState(value)
  const send = (event: FormEvent) => { event.preventDefault(); if (name.trim()) save(name.trim()) }
  return <form className="space-y-2" onSubmit={send}><label className="block space-y-1"><span>{label}</span>
    <input className="field" autoFocus required maxLength={NAME_MAX} value={name} disabled={busy} placeholder={t('Such as “Work”')} onChange={event => setName(event.target.value)}/></label>
    <div className="actions"><button type="button" className="btn" disabled={busy} onClick={close}>{t('Cancel')}</button><button className="btn" disabled={busy || !name.trim()}>{submit}</button></div></form>
}

/** The accounts of each AI program: which one answers, who is signed in by the program's own word, and one more or one less. */
export function AiAccounts({ changed }: { changed?: () => void | Promise<void> }) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run } = useAction()
  const [programs, setPrograms] = useState<AiAccountsOf[]>(), [oneLogin, setOneLogin] = useState<AiOneLogin[]>([]), [failure, setFailure] = useState('')
  const [statuses, setStatuses] = useState<Record<string, AccountStatus>>({}), [install, setInstall] = useState<AiInstallState | null>(null)
  const [open, setOpen] = useState<{ what: 'add' | 'rename' | 'remove'; id: string }>(), [left, setLeft] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    let here = true
    void api.aiAccounts().then(found => { if (here) { setPrograms(found.programs); setOneLogin(found.oneLogin) } }, problem => {
      if (!here) return
      // In a browser, without the app, nobody may see or change them. Then there is nothing to show.
      if ((problem as { status?: number }).status === 403) setPrograms([]); else setFailure(errorMessage(problem))
    })
    // A sign-in can be under way already, such as when this window was opened again.
    void api.installState().then(({ install }) => { if (here && install?.account && isBusy(install)) setInstall(install) }).catch(() => undefined)
    return () => { here = false }
  }, [api])
  const check = useCallback(async (id: string) => {
    const status = await api.aiAccountStatus(id)
    if (alive.current) setStatuses(all => ({ ...all, [id]: status }))
  }, [api])
  const signingIn = isBusy(install)
  useEffect(() => {
    if (!signingIn) return
    let live = true
    const timer = setInterval(() => void api.installState().then(({ install: next }) => {
      if (!live) return
      setInstall(next?.account ? next : null)
      if (next?.account && !isBusy(next)) void check(next.account).catch(() => undefined)
    }).catch(() => undefined), 1000)
    return () => { live = false; clearInterval(timer) }
  }, [api, signingIn, check])
  const act = (what: string, call: () => Promise<AiAccountsOf[]>) => run(what, async () => { setLeft(''); setPrograms(await call()); setOpen(undefined); await changed?.() })
  const signIn = async (id: string) => { const { install } = await api.signInAiAccount(id); if (alive.current) setInstall(install) }
  const add = (program: string, name: string) => run('add', async () => {
    setLeft('')
    const { added, programs } = await api.addAiAccount(program, name)
    setPrograms(programs); setOpen(undefined); await changed?.()
    await signIn(added)
  })
  const remove = (id: string, product: string) => act('remove', async () => {
    const { signedOut, programs } = await api.removeAiAccount(id)
    if (!signedOut) setLeft(t('The account is gone from Solum. {product} did not confirm that it signed out, so its login can still be in the keychain of this computer or valid at its maker.', { product }))
    return programs
  })
  const locked = !!busy || signingIn
  const nameIn = ({ program, product, accounts }: AiAccountsOf, id: string) => id === program || id === `${program}@login` ? t('Login of this computer') : accounts.find(one => one.id === id)?.name ?? product
  const account = (of: AiAccountsOf, id: string, own: boolean) => {
    const status = statuses[id], name = nameIn(of, id), who = [status?.who?.email, status?.who?.organization, status?.who?.plan].filter(Boolean).join(' · ')
    const mine = install?.account === id ? install : undefined
    return <li key={id} className="space-y-2">
      <div className="flex items-center gap-2 flex-wrap"><strong className="break-words min-w-0">{name}</strong>
        {status && <StatusPill tone={status.signedIn && !status.problem ? 'success' : 'warning'}>{t(status.problem ? 'Not used' : status.signedIn ? 'Signed in' : status.signedIn === false ? 'Not signed in' : 'Unknown')}</StatusPill>}
        <span className="ml-auto flex gap-2 flex-wrap">
          <button type="button" className="btn" disabled={locked} aria-label={t('Check who is signed in: {name}', { name })} onClick={() => void run(`check ${id}`, () => check(id))}>{t(busy === `check ${id}` ? 'Checking…' : 'Check')}</button>
          {!own && !status?.signedIn && <button type="button" className="btn" disabled={locked} aria-label={t('Sign in to the account {name}', { name })} onClick={() => void run('sign-in', () => signIn(id))}>{t('Sign in')}</button>}
          {!own && <button type="button" className="btn" disabled={locked} aria-label={t('Rename the account {name}', { name })} onClick={() => setOpen({ what: 'rename', id })}>{t('Rename')}</button>}
          {!own && <button type="button" className="btn" disabled={locked} aria-label={t('Remove the account {name}', { name })} onClick={() => setOpen({ what: 'remove', id })}>{t('Remove')}</button>}
        </span></div>
      {who && <p className="muted break-words" translate="no">{who}</p>}
      {status?.problem && <p role="alert">{errorText(inEnglish(status.problem), status.problem, locale)}</p>}
      {status?.same && <p role="status">{t('This is the same account as “{other}”, so its limits are the same too. To add another one, sign out of this one in your browser first.', { other: nameIn(of, status.same) })}</p>}
      {mine && (isBusy(mine) || mine.step === 'failed') && <div className="flex items-center gap-2 flex-wrap" role={mine.step === 'failed' ? 'alert' : 'status'}>
        <span>{mine.problem ? errorText(inEnglish(mine.problem), mine.problem, locale) : t(mine.step === 'sign_in' ? 'Finish the sign-in in your browser. If another account is open there, change to the right one first.' : 'Checking…')}</span>
        {isBusy(mine) && <button type="button" className="btn" onClick={() => void run('stop', async () => { setInstall((await api.stopInstall()).install) })}>{t('Stop')}</button>}</div>}
      {open?.id === id && open.what === 'rename' && <NameForm label={t('Name of the account')} value={name} submit={t('Save')} busy={!!busy} close={() => setOpen(undefined)} save={next => void act('rename', () => api.renameAiAccount(id, next))}/>}
      {open?.id === id && open.what === 'remove' && <div role="group" aria-label={t('Remove the account {name}', { name })} className="space-y-2">
        <p>{t('{product} signs out of this account, and its folder on this computer is deleted with everything that {product} keeps in it. The account itself stays at its maker.', { product: of.product })}{of.answers === id && ' ' + t('From then on, the login of this computer answers again.')}</p>
        <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={() => setOpen(undefined)}>{t('Cancel')}</button>
          <button type="button" className="btn danger" disabled={locked} onClick={() => void remove(id, of.product)}>{t('Remove the account')}</button></div></div>}
    </li>
  }
  const shown = programs?.filter(({ installed, accounts }) => installed || accounts.length)
  if (programs && !shown?.length && !oneLogin.length) return null
  return <Group title={t('Several accounts')} hint={t('Each account that you add has a folder of its own on this computer, where its program signs in and keeps its login. Solum never reads that, and no backup, export or sync has it. Limits and usage are counted for each account. Solum chooses another account by itself only when you add it under “Programs that Solum may choose”.')}>
    {shown?.map(of => <article key={of.program} className="settings-list space-y-3" aria-label={t('Accounts of {product}', { product: of.product })}>
      <h4>{of.product}</h4>
      {!of.asked && <p className="muted">{t('Solum sends nothing to {product} yet, so none of its accounts answers. You can already sign in to them here.', { product: of.product })}</p>}
      {(!!of.accounts.length || of.answers !== `${of.program}@login`) && <>
        {of.asked && <Row id={`answers-${of.program}`} label={t('Answers with')} hint={t('From the next message, job or Task on, in all of your workspaces.')}>
          <select id={`answers-${of.program}`} aria-label={t('Account that answers for {product}', { product: of.product })} disabled={locked} value={of.answers && (of.answers.endsWith('@login') || of.accounts.some(({ id }) => id === of.answers)) ? of.answers : ''}
            onChange={event => { const next = event.target.value; void act('choose', () => api.chooseAiAccount(next)) }}>
            {!(of.answers?.endsWith('@login') || of.accounts.some(({ id }) => id === of.answers)) && <option value="" disabled>{t('Not known. Choose one.')}</option>}
            {[`${of.program}@login`, ...of.accounts.map(({ id }) => id)].map(id => <option key={id} value={id}>{nameIn(of, id)}</option>)}
          </select></Row>}
        <ul className="space-y-3">{account(of, `${of.program}@login`, true)}{of.accounts.map(({ id }) => account(of, id, false))}</ul></>}
      {open?.what === 'add' && open.id === of.program ? <NameForm label={t('Name of the account')} submit={t('Add and sign in')} busy={locked} close={() => setOpen(undefined)} save={name => void add(of.program, name)}/>
        : of.installed && <button type="button" className="btn" disabled={locked} aria-label={t('Add an account for {product}', { product: of.product })} onClick={() => setOpen({ what: 'add', id: of.program })}>{t('Add an account')}</button>}
    </article>)}
    {oneLogin.map(({ program, product, why }) => <article key={program} className="settings-list space-y-1" aria-label={product}><h4>{product}</h4><p className="muted">{errorText(inEnglish(why), why, locale)}</p></article>)}
    {left && <p role="status">{left}</p>}
    {(error || failure) && <p role="alert">{error || failure}</p>}
  </Group>
}
