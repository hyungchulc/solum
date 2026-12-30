import { useEffect, useRef, useState } from 'react'
import { Copy, Download } from 'lucide-react'
import { REPORT_PARTS, type ReportPart } from '../../../../packages/core/src/problemReport'
import { useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'
import {saveFile} from '../desktopFiles'

const parts: Record<ReportPart, { name: MessageKey; holds: MessageKey }> = {
  system: { name: 'Versions and system', holds: 'Solum, Node.js, SQLite and the kind of system' },
  setup: { name: 'Setup health', holds: 'What “Check setup” finds. It asks installed commands whether they are signed in.' },
  counts: { name: 'Counts', holds: 'How many records, chats and other things there are, and none of their names' },
  settings: { name: 'Settings', holds: 'Switches and choices. Of what you typed, only whether it is changed.' },
  jobs: { name: 'Failed jobs', holds: 'Which kinds of jobs failed and how often. Not their names or messages.' },
  stops: { name: 'Stops and errors', holds: 'When Solum stopped unexpectedly, and the kinds and places of its own errors. Never their texts.' },
}

/**
 * What the user wrote. It outlives the window, so closing Help loses nothing. It is never written to the disk, and is gone once
 * another workspace is open, also a restored one: what was written about one must not get into the report of the other.
 */
export const reportDraft = { workspace: '', text: '' }

/** The report is made by solumd. What it answers is one text, and exactly that is shown, saved and copied. */
export function ReportProblem({ workspace }: { workspace: string }) {
  const { t } = useI18n()
  const api = useApi()
  const [text, setText] = useState(() => {
    if (reportDraft.workspace !== workspace) Object.assign(reportDraft, { workspace, text: '' })
    return reportDraft.text
  })
  const [chosen, setChosen] = useState<readonly ReportPart[]>(REPORT_PARTS)
  const [report, setReport] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const pending = useRef<AbortController>(undefined), shown = useRef<HTMLPreElement>(null)
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => { if (report !== undefined) shown.current!.focus() }, [report])

  /** What is on the screen is no longer what would be made, so it goes, and one that is still being made too. */
  const changed = () => {
    if (report !== undefined || busy) setNote(t('You changed something. Show the report again.'))
    pending.current?.abort(); pending.current = undefined
    setBusy(false); setReport(undefined); setError('')
  }
  const make = async () => {
    if (pending.current) return
    const mine = pending.current = new AbortController()
    setBusy(true); setError(''); setNote(''); setReport(undefined)
    try {
      const answer = await api.problemReport(text, chosen, mine.signal)
      if (pending.current === mine) setReport(answer.report)
    } catch (failure) { if (pending.current === mine) setError(errorMessage(failure)) }
    finally { if (pending.current === mine) { pending.current = undefined; setBusy(false) } }
  }
  const save = async (report:string,trusted:boolean) => {
    const name = `solum-problem-report-${new Date().toLocaleDateString('sv')}.txt`
    try{
      const saved=await saveFile(api,name,new Blob([report],{type:'text/plain;charset=utf-8'}),trusted)
      setError('');setNote(saved?t('{name} should be in your downloads now. If it is not, copy the report instead.',{name:saved}):'')
    }catch(failure){setNote('');setError(errorMessage(failure))}
  }
  const copy = async (report: string) => {
    try { await navigator.clipboard.writeText(report); setNote(t('Copied')) } catch { setNote(t('Select and copy manually')) }
  }

  return <div className="space-y-4">
    <p>{t('Solum makes the report on this computer and sends it nowhere. You see all of it first. Then you save or copy it, and give it to whoever helps you.')}</p>
    <div><label className="block">{t('What happened?')}<textarea className="field" rows={5} aria-describedby="report-hint" value={text}
      placeholder={t('What did you do, and what did Solum do instead of what you expected?')} onChange={event => { setText(reportDraft.text = event.target.value); changed() }}/></label>
      <p id="report-hint" className="muted mt-1">{t('This goes into the report as you write it. Leave out what others should not read.')}</p></div>
    <fieldset className="space-y-2"><legend className="font-medium mb-1">{t('What goes along')}</legend>
      {REPORT_PARTS.map(part => <label key={part} className="flex gap-2 items-start"><input type="checkbox" checked={chosen.includes(part)}
        onChange={event => { setChosen(REPORT_PARTS.filter(other => other === part ? event.target.checked : chosen.includes(other))); changed() }}/>
        <span>{t(parts[part].name)}<span className="block muted">{t(parts[part].holds)}</span></span></label>)}
    </fieldset>
    <button type="button" className="btn primary" aria-disabled={busy} onClick={() => void make()}>{t(busy ? 'Making the report…' : 'Show the report')}</button>
    {error && <p role="alert">{error}</p>}
    {report !== undefined && <section className="space-y-2" aria-label={t('The report')}>
      <p className="muted">{t('This is the whole report, exactly as it is saved or copied. It is in English, so that whoever helps you can read it.')}</p>
      <pre ref={shown} className="report-text" tabIndex={0} role="region" aria-label={t('Text of the report')}>{report}</pre>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn" onClick={event => void save(report,event.isTrusted)}><Download/>{t('Save as a file')}</button>
        <button type="button" className="btn" onClick={() => void copy(report)}><Copy/>{t('Copy')}</button></div>
    </section>}
    <p role="status">{note}</p>
  </div>
}
