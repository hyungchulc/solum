import { useEffect, useRef, useState } from 'react'
import { programName } from '../../../../packages/core/src/models/programNames'
import type { FoundProgram, ProgramView } from '../../../../packages/core/src/models/programs'
import { useApi } from '../workspace'
import { useI18n } from '../i18n'
import { Group, Row } from './settingsParts'
import { errorMessage, useAction } from './ui'
import { brand, brandOfModel, ProgramMark } from './ProgramBrand'

/** By what it says, and only by its command as long as it does not say it. The catalogue name is the same as in Setup and the pickers. */
export function programLabel({command,meant,found}:ProgramView):string {
  const used = found.find(one=>one.used) ?? found[0]
  const is = used?.is ?? meant
  const raw = is==='unknown' ? command==='cursor-agent' ? command : programName(meant) : programName(is, used?.version)
  const listed = raw === command ? undefined : brandOfModel(command, raw)
  return listed ? brand(listed).name : raw
}
const brandOrder = (program:ProgramView) => { const id = brandOfModel(program.command, programLabel(program)); return id ? brand(id).order : 1000 }

/** Where one program is, in which version, and which others are there under its name. */
export function ProgramPlaces({program}:{program:ProgramView}) {
  const {t} = useI18n(), {found,gone,meant,choice} = program
  const said = ({is,version}:FoundProgram) => [is==='unknown'?t('Unknown program'):programName(is,version),version??t('version not known')].join(' ')
  return <>
    {gone && <p role="status" className="break-words">{t('The one that you chose is gone: {path}. Solum takes no other one by itself, so nothing answers here until you choose.',{path:gone})}</p>}
    {found.map(one=><p key={one.path} className="muted break-words">{one.used?`${said(one)} · ${one.shown}`:t('Another one is at {path}: {program}',{path:one.shown,program:said(one)})}
      {choice && one.used && one.is!=='unknown' && one.is!==meant && <> {t('Solum sends nothing to it, because it is not {program}.',{program:programName(meant)})}</>}</p>)}
  </>
}

/** Which file answers for each AI program. Opening this asks every one of them for its version, and nothing else. */
export function ModelPrograms({changed,unnamed=false,inline=false}:{inline?:boolean;changed?:()=>void|Promise<void>;/** A name in the list of models waits for this look. */unnamed?:boolean}) {
  const api = useApi(), {t} = useI18n(), {busy,error,run} = useAction(), [programs,setPrograms] = useState<ProgramView[]>(), [failure,setFailure] = useState('')
  const after = useRef({changed,unnamed})
  after.current = {changed,unnamed}
  useEffect(()=>{
    const stop = new AbortController()
    void api.programs(stop.signal).then(found=>{ if (stop.signal.aborted) return; setPrograms(found);if (after.current.unnamed) void after.current.changed?.() },reason=>{ if (!stop.signal.aborted) setFailure(errorMessage(reason)) })
    return ()=>stop.abort()
  },[api])
  const choose = (command:string,path:string) => run(command,async()=>{ setPrograms(await api.chooseProgram(command,path||null));void changed?.() })
  const here = programs?.filter(({found,gone})=>found.length>0||gone).toSorted((a,b)=>brandOrder(a)-brandOrder(b))
  const content = <>
    {here?.map(program=>{
      const {command,found,gone,chosen,choice} = program, name = programLabel(program), listed = brandOfModel(command, name), label = t('Which {name} Solum uses',{name})
      return <div key={command}>
        <Row label={<span className="program-name">{listed&&<ProgramMark id={listed} size={18}/>}{name}</span>} id={choice?`program-${command}`:undefined}>{choice && (found.length>1||chosen!==undefined) && <select id={`program-${command}`} className="field" aria-label={label} disabled={!!busy} value={gone?'gone':chosen??''} onChange={event=>void choose(command,event.target.value)}>
          <option value="">{t('The first one that is found')}</option>
          {gone && <option value="gone" disabled>{t('Gone: {path}',{path:gone})}</option>}
          {found.map(one=><option key={one.path} value={one.path} disabled={one.is!=='unknown'&&one.is!==program.meant}>{[one.shown,one.version].filter(Boolean).join(' · ')}</option>)}
        </select>}</Row>
        <div className="settings-list"><ProgramPlaces program={program}/></div>
      </div>
    })}
    {here && !here.length && <p className="muted">{t('No AI program was found on this computer.')}</p>}
    {(error||failure) && <p role="alert">{error||failure}</p>}
  </>
  return inline ? content : <Group title={t('Which program answers')} hint={t('Solum asks each program for its version, and nothing else. It changes and removes none of them. Without a choice, it uses the first one that it finds.')}>{content}</Group>
}
