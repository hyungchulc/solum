import { createContext, useContext, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { isImeEvent } from '../commandPalette'
import { Boundary, ShortReport, type Failure } from './Boundary'
import { CopyText, Modal } from './ui'

/** Opens the report in Help. Where there is no Help, a short report is made on the spot. */
export const OpenReport = createContext<(() => void) | undefined>(undefined)

type Kind =
  /** One of the views. It can be mounted while another one is on the screen. */
  | 'page'
  | 'inspector'
  | 'dialog'
  /** Lies over the workspace, which goes on being used. */
  | 'floating'
  /** All that a small window of its own shows. */
  | 'window'
interface Props { kind: Kind; visible?: boolean; close?: () => void; onFailureVisible?: (visible: boolean) => void; children: ReactNode }

function Failed({ kind, visible = true, close, onFailureVisible, fault, words, tries, again }: Omit<Props, 'children'> & Failure) {
  const { t } = useI18n()
  const report = useContext(OpenReport)
  const sentence = useRef<HTMLParagraphElement>(null)
  const [short, setShort] = useState(false)
  useEffect(() => {
    if (!visible) return
    // Not away from what somebody is writing, or doing in a dialog, somewhere else. It is read out all the same.
    const busy = document.activeElement?.closest('dialog[open]') ?? document.activeElement?.closest('input,textarea,select')
    if (!busy || busy.contains(sentence.current)) sentence.current?.focus()
  }, [visible, tries])
  useEffect(() => {
    if (!visible || !onFailureVisible) return
    onFailureVisible(true)
    return () => onFailureVisible(false)
  }, [visible, onFailureVisible])
  const small = kind === 'window'
  useEffect(() => {
    if (!small || !close) return
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !isImeEvent(event)) { event.preventDefault(); close() } }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [small, close])
  const retry = () => {
    again()
    // The button is gone when it works. A dialog takes the focus itself.
    requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) document.getElementById('main-content')?.focus() })
  }
  const text = <p ref={sentence} tabIndex={-1} role="alert">{t(tries ? 'It went wrong again here, and the rest of Solum still works.' : 'Something went wrong here, and the rest of Solum still works.')}</p>
  const buttons = <>
    <button type="button" className="btn primary" onClick={retry}>{t('Try again')}</button>
    <button type="button" className="btn" onClick={report ?? (() => setShort(true))}>{t('Report a problem')}</button>
    {close && kind !== 'dialog' && <button type="button" className="btn" onClick={close}>{t('Close')}</button>}
  </>
  const more = short && <ShortReport fault={fault} hint={t('Copy this and give it to whoever helps you. Solum sends it nowhere.')}>{text => <CopyText words text={text}/>}</ShortReport>
  // The workspace shows them itself, but a dialog lies over that, and a small window has nothing else.
  const written = !!words.length && <div className="space-y-2"><p className="muted">{t('What you were writing when something went wrong:')}</p>{words.map(text => <CopyText key={text} words text={text}/>)}</div>
  const all = <>{text}<div className="flex flex-wrap gap-2">{buttons}</div>{more}</>
  if (kind === 'dialog') return <Modal title={t('Something went wrong')} close={close ?? (() => {})}><div className="space-y-3">{all}{written}</div></Modal>
  if (kind === 'floating') return <div className="refresh-notice fixed bottom-4 left-4 right-4 z-50"><span>{text}{more}</span>{buttons}</div>
  if (kind === 'inspector') return <div className="space-y-3" hidden={!visible}>{all}</div>
  if (kind === 'window') return <div className="card space-y-3">{all}{written}</div>
  return <div className="page" hidden={!visible}><section className="card space-y-3">{all}</section></div>
}

const Outlives = createContext<Map<string, unknown> | undefined>(undefined)
/** As `useState`, for what is still there when the part around it has failed and is tried again. Only in memory. */
export function useKeptState<T>(name: string, first: T) {
  const kept = useContext(Outlives)
  const state = useState(() => kept?.has(name) ? kept.get(name) as T : first)
  useEffect(() => { kept?.set(name, state[0]) }, [kept, name, state[0]])
  return state
}

/** A part of the window that can fail alone. Everything around it works on. */
export function Part({ children, ...props }: Props) {
  const [kept] = useState(() => new Map<string, unknown>())
  return <Outlives value={kept}><Boundary failure={failure => <Failed {...props} {...failure}/>}>{children}</Boundary></Outlives>
}

/** For a dialog that a page opens, so that the page stays when the dialog fails. */
export function dialogPart<P extends { close: () => void }>(Dialog: ComponentType<P>) {
  return (props: P) => <Part kind="dialog" close={props.close}><Dialog {...props}/></Part>
}
