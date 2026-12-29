import { useEffect, useRef, type ReactNode } from 'react'
import { Bug, CircleHelp, Keyboard, Lightbulb, X } from 'lucide-react'
import type { SolumSettings } from '../api'
import { isImeEvent } from '../commandPalette'
import { helpTopics, type HelpPlace } from '../help'
import { useI18n } from '../i18n'
import { pressed, shortcutPlaces, shortcuts, shownKeys, type ShortcutId } from '../shortcuts'
import { ReportProblem } from './ReportProblem'

const groups = [...new Set(helpTopics.map(({ group }) => group))]
const ids = Object.keys(shortcuts) as ShortcutId[]
const places = Object.keys(shortcutPlaces) as (keyof typeof shortcutPlaces)[]

function ShortcutList({ general }: { general: SolumSettings['general'] }) {
  const { t } = useI18n()
  return <>
    <p className="muted mb-4">{t('These are the keys of now. All of them work while Solum is in front. Tab, Space, Enter and the arrow keys work in buttons, menus and lists as everywhere else.')}</p>
    {places.map(place => <table key={place} className="help-keys"><caption>{t(shortcutPlaces[place])}</caption><tbody>
      {ids.filter(id => shortcuts[id].place === place).map(id => <tr key={id}><th scope="row">{t(shortcuts[id].does)}
        {'setting' in shortcuts[id] && <span className="muted"> · {t('Can be changed in Settings')}</span>}</th>
        <td>{shownKeys(id, general).map(keys => <kbd key={keys}>{keys}</kbd>)}</td></tr>)}
    </tbody></table>)}
    <p className="muted">{t('In the notes and in the page editor, Command and Control both work.')}</p>
  </>
}

/** Help in one window: the topics, the shortcuts and the report. It can be opened over another dialog, and takes nothing away there. */
export function HelpWindow({ general, workspace, place, go, close, showTips }: {
  general: SolumSettings['general']
  /** Its key. A report of one workspace is not shown for another. */
  workspace: string
  place: HelpPlace; go: (place: HelpPlace) => void; close: () => void
  /** Not there while the tips are shown already. */
  showTips?: () => void
}) {
  const { t } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null), pane = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  // To the text, so that it is read out and the arrow keys scroll it. A click in the list keeps the focus there.
  useEffect(() => { if (!dialog.current!.querySelector('nav')!.contains(document.activeElement)) pane.current!.focus() }, [place])
  const topic = helpTopics.find(({ id }) => id === place)
  const title = t(topic ? topic.title : place === 'shortcuts' ? 'Keyboard shortcuts' : 'Report a problem')
  const link = (to: HelpPlace, label: string, icon: ReactNode = null) => <button type="button" key={to} aria-current={to === place ? 'page' : undefined} onClick={() => go(to)}>{icon}<span>{label}</span></button>
  return <dialog ref={dialog} className="settings-window settings-backdrop help-window" aria-label={t('Solum Help')} onCancel={event => { event.preventDefault(); close() }}
    onKeyDown={event => {
      if (isImeEvent(event) || !pressed(event, 'close')) return
      // Not for Settings or anything else behind this.
      event.preventDefault(); event.stopPropagation(); close()
    }}>
    <aside className="settings-sidebar"><h2>{t('Solum Help')}</h2><nav className="help-nav" aria-label={t('Help topics')}>
      {link('shortcuts', t('Keyboard shortcuts'), <Keyboard/>)}{link('report', t('Report a problem'), <Bug/>)}
      {showTips && <button type="button" onClick={() => { showTips(); pane.current?.focus() }}><Lightbulb/><span>{t('Show the tips on Home again')}</span></button>}
      {groups.map(group => <div key={group} role="group" aria-label={t(group)}><h3>{t(group)}</h3>
        {helpTopics.filter(item => item.group === group).map(({ id, title }) => link(id, t(title), <CircleHelp/>))}</div>)}
    </nav></aside>
    <div className="settings-content"><header className="settings-header"><div><h2 id="help-title">{title}</h2>{topic && <p>{t(topic.group)}</p>}</div>
      <button type="button" className="icon" aria-label={t('Close')} onClick={close}><X/></button></header>
      <div ref={pane} className="settings-pane" role="region" aria-labelledby="help-title" tabIndex={0} key={place}>
        {topic ? <div className="space-y-3 help-text">{topic.text.map(text => <p key={text}>{t(text)}</p>)}</div>
          : place === 'shortcuts' ? <ShortcutList general={general}/> : <ReportProblem key={workspace} workspace={workspace}/>}
      </div>
    </div>
  </dialog>
}
