import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bell, X } from 'lucide-react'
import { type MemorySystemKind, type Notice, type NoticeList } from '../api'
import { useApi } from '../workspace'
import { formatCurrency, formatMoment, formatNumber, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { errorMessage, memoryNames, shortDate, stamp } from './ui'
import { nativeNotices } from '../nativeNotices'
import { openedModels } from '../openedModels'
import { jobName } from '../i18n/jobLabels'
import { windowName } from '../limits'
import { failureText, lateReason, lateText } from '../runText'
import { brandNameOf } from './ProgramBrand'
import { formatBytes, SpaceUsed } from './StoragePanel'
import { FIRST_CAPTURE, NEEDS_PERMISSION, NO_ANSWER, SCREEN_HOW } from './ScreenRecording'
import { useOnline } from './OfflineNotice'
import { workName } from './AfterStop'
import { askedBy, wishes } from './memoryLayers'
import { openedAsk } from '../openedAsk'
import { openedConnection } from '../openedConnection'

const EVERY = 60_000
/** How long a new one stays over the page. After that it is behind the bell. */
const POPUP_FOR = 12_000
/** The longest wait between tries while solumd does not answer. */
const MOST = 5 * 60_000
export type NoticePage = 'One DB'|'Scheduler'|'Memory'|'Usage'|'Meetings'|'Security'|'Models'|'Connections'|'Capture'|'Storage'|'Stop'|'Log'|'Dashboard'
const pages = {due:'One DB',task_ended:'One DB',task_waiting:'One DB',meeting_summary:'Meetings',job_failed:'Scheduler',job_done:'Scheduler',jobs_late:'Scheduler',job_long:'Scheduler',eval_low:'Scheduler',case_failed:'Scheduler',proposal:'Memory',memory_list:'Memory',agent_change:'Security',forest_ask:'Security',passwords_locked:'Connections',connection_stopped:'Connections',channel_paused:'Connections',devices_elsewhere:'Connections',budget:'Usage',limit:'Usage',new_models:'Models',capture_delayed:'Capture',disk_space:'Storage',stopped:'Stop',brief:'Dashboard'} as const satisfies Record<Notice['kind'],NoticePage>
/** Something is held up until the user says yes or no. These stand together, before all news. */
const waitsForYes = (notice:Notice) => notice.kind==='proposal'||notice.kind==='forest_ask'||notice.kind==='task_waiting'||notice.kind==='job_done'&&!!notice.waits||notice.kind==='agent_change'&&!notice.expired&&!notice.unclear
/** With nothing cut off, only the log has more to say about a stop. */
const pageOf = (notice:Notice):NoticePage => notice.kind==='stopped'&&!notice.work.length ? 'Log' : notice.kind==='job_done'&&notice.taskId ? 'One DB' : pages[notice.kind]
/** Where it leads, with the record or the run of a job that it is about. What is about several of them leads to the page that has them all. */
export function placeOf(notice:Notice):[page:NoticePage,id?:string,jobId?:string] {
  const page = pageOf(notice)
  if (notice.kind==='due') return notice.records.length===1 ? [page,notice.records[0]!.id] : [page]
  if (notice.kind==='meeting_summary'||notice.kind==='task_ended'||notice.kind==='task_waiting') return [page,notice.recordId]
  if (notice.kind==='job_done'&&notice.taskId) return [page,notice.taskId]
  if (notice.kind==='jobs_late') return notice.jobs.length===1 ? [page,notice.jobs[0].run,notice.jobs[0].id] : [page]
  return 'run' in notice&&!('others' in notice&&notice.others?.length) ? [page,notice.run,notice.job.id] : [page]
}
const actions = {'One DB':'Open the record',Meetings:'Open',Scheduler:'Open',Memory:'Open',Usage:'Open',Security:'Open',Models:'Look at them',Connections:'Open',Capture:'Open the settings for it',Storage:'Open the settings for it',Stop:'Show what was cut off',Log:'View log',Dashboard:'Open the brief'} as const satisfies Record<NoticePage,MessageKey>

type Due = Extract<Notice,{kind:'due'}>
/** What is due is told as it comes, and not when a window opens long after: then it is only behind the bell. */
const JUST_NOW = 5*60_000
/** For one, and for several that came together. An event of a whole day begins at no time. */
const DUE = {
  ahead:{task:'A task is due soon',event:'An event begins soon',many:'{count} tasks and events are coming up'},
  now:{task:'A task is due',event:'An event begins now',day:'An event is today',many:'{count} tasks and events are due'},
  late:{task:'A task came due while you were away',event:'An event has begun',day:'An event is today',many:'{count} tasks and events came due while you were away'},
} as const satisfies Record<Due['when'],{task:MessageKey;event:MessageKey;day?:MessageKey;many:MessageKey}>
const TASK_ENDED = {done:'A task is finished',partly:'A task is partly done',failed:'A task did not succeed',interrupted:'A task was cut off'} as const satisfies Record<Extract<Notice,{kind:'task_ended'}>['outcome'],MessageKey>
const dueTime = (due:string,locale:SupportedLocale) => due.length===10?shortDate(due,locale):formatMoment(locale,due)

/** Bring the Solum window forward, such as after its system notification was clicked. Best effort: outside the desktop app there is no window to show. */
export async function showWindow() {
  if (typeof window==='undefined' || !('__TAURI_INTERNALS__' in window)) return
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    const app = getCurrentWindow()
    await app.show(); await app.unminimize(); await app.setFocus()
  } catch { /* The window may already be in front; nothing depends on this. */ }
}

/** A minute, or less when something is due before that. */
const untilNext = ({nextAt}:NoticeList) => nextAt?Math.max(1000,Math.min(EVERY,Date.parse(nextAt)-Date.now())):EVERY

/** `assistant` is what the assistant is called. */
function useWords(memory:MemorySystemKind,assistant='') {
  const {t,locale} = useI18n()
  return (notice:Notice):{title:string;detail:string} => {
    switch (notice.kind) {
      case 'capture_delayed':
        return notice.permission ? {title:t(NEEDS_PERMISSION),detail:t(SCREEN_HOW)} : {title:t('No captures'),detail:t(notice.failed?NO_ANSWER:FIRST_CAPTURE)}
      case 'due': {
        const {when,records} = notice, [one] = records, names = DUE[when]
        // While Solum is incognito it says that something is due, and not what.
        if (records.length!==1||!one) return {title:t(names.many,{count:formatNumber(locale,records.length)}),detail:records.map(({title})=>title).filter(Boolean).join(' · ')||t('Solum is incognito, so it does not say what they are.')}
        return {title:t(one.type==='event'&&one.due.length===10&&'day' in names?names.day:names[one.type]),detail:[one.title,dueTime(one.due,locale)].filter(Boolean).join(' · ')}
      }
      case 'meeting_summary': {
        const left = [notice.todos&&t('To-dos: {count}',{count:formatNumber(locale,notice.todos)}),notice.questions&&t('Open questions: {count}',{count:formatNumber(locale,notice.questions)})].filter(Boolean)
        // How many first, because a long name is cut off.
        return left.length ? {title:t('A meeting has something to follow up'),detail:[...left,notice.title].join(' · ')} : {title:t('Meeting summary saved on this computer'),detail:notice.title}
      }
      case 'task_ended': return {title:t(TASK_ENDED[notice.outcome]),
        detail:notice.title+(notice.outcome==='interrupted'?' · '+t('Solum stopped while it ran. Open it to run it again.'):'')}
      case 'task_waiting': return {title:t('A task waits for you to start it'),detail:notice.title+' · '+t('Nothing of it has begun. Open it to start or cancel it.')}
      case 'job_failed': {
        const all=[notice.job,...notice.others??[]].map(({id,type,name})=>jobName(id,type,name,t))
        // What to do comes first, because long words of a program are cut off.
        return {title:all.length>1?t('{count} jobs failed',{count:formatNumber(locale,all.length)}):t('{job} failed',{job:all[0]}),
          detail:[notice.runs>1&&t('{count} failed runs since {time}.',{count:formatNumber(locale,notice.runs),time:formatMoment(locale,notice.since)}),
            notice.signIn&&t('Sign in to {programs} again, then it can go on at the next time.',{programs:notice.signIn.join(', ')}),all.length>1&&all.join(', ')+'.',failureText(notice,locale)].filter(Boolean).join(' ')}
      }
      case 'stopped': return {title:t('Solum stopped unexpectedly'),detail:notice.work.length?t('Cut off: {work}',{work:notice.work.map(work=>workName(work,t)).join(', ')}):t('Nothing was cut off.')}
      case 'job_done': return notice.taskId?{title:t('{job}: a Task waits for you',{job:notice.job.name}),detail:t('Nothing of it has begun. Open it to start or cancel it.')}:notice.ended?{title:t('{job} has ended',{job:notice.job.name}),detail:t('The model said that what you wait for is true. Its last answer is with the runs of the job, in the Scheduler.')}:{title:t('{job} has an answer',{job:notice.job.name}),detail:t(notice.noteId?'It is a new note in One DB, and with the runs of the job.':'It is with the runs of the job, in the Scheduler.')}
      case 'brief': return {title:t('Your brief for today is ready'),detail:t('Things for today: {count}.',{count:formatNumber(locale,notice.count)})}
      case 'jobs_late': {
        const name=(job:typeof notice.jobs[number])=>jobName(job.id,job.type,job.name,t),[first,...others]=notice.jobs
        return others.length?{title:t('{count} jobs did not run on time',{count:formatNumber(locale,notice.jobs.length)}),detail:lateReason(notice,t,locale)+' '+notice.jobs.map(name).join(', ')}
          :{title:t('{job} did not run on time',{job:name(first)}),detail:lateText({...notice,...first},t,locale)}
      }
      case 'job_long': return {title:t('A job is taking very long'),detail:t('{job} has been at work on the same thing for over an hour, so it may hang. Other jobs go on. You can stop it in Live activity.',{job:jobName(notice.job.id,notice.job.type,notice.job.name,t)})}
      case 'eval_low': return {title:t('{job} scored {score}%',{job:jobName(notice.job.id,notice.job.type,notice.job.name,t),score:formatNumber(locale,notice.score)}),detail:t('That is below your mark of {mark}%.',{mark:formatNumber(locale,notice.mark)})}
      case 'case_failed': return {title:t('Saved cases that failed: {failed} of {count}',{failed:formatNumber(locale,notice.failed),count:formatNumber(locale,notice.cases)}),detail:t('{job} has asked the questions again that you saved from rated answers.',{job:jobName(notice.job.id,notice.job.type,notice.job.name,t)})}
      case 'memory_list': return {title:t('Solum began a new list of proposals for {memory}',{memory:memoryNames[notice.system]}),detail:t('The old one was damaged, such as by a power cut. Your pages are as they were. What waited for your approval there is not in the new list. The damaged file is still here: {file}',{file:notice.file})}
      case 'proposal': return {title:t(wishes[notice.change],{name:askedBy(notice,assistant||'Solum')||t('An agent'),page:notice.title}),detail:t('Nothing is changed before your yes.')
        +(notice.system===memory?'':' '+t('Memory shows {current} now. Choose {other} there to decide.',{current:memoryNames[memory],other:memoryNames[notice.system]}))}
      case 'agent_change': if(notice.expired) return {title:t(notice.expired>1?'Questions of agents were not answered in time: {count}':'A question of an agent was not answered in time',{count:notice.expired}),
        // Of several without one name, nothing is said about who they are by.
        detail:(notice.viaInbox&&notice.agent?t('“{name}” comes in through the inbox, with the token that you gave it.',{name:notice.agent})+' ':notice.known&&notice.agent?t('“{name}”, an agent on this computer that you have let in.',{name:notice.agent})+' ':notice.agent?t('It calls itself “{name}”.',{name:notice.agent})+' ':notice.expired>1?'':t('It has given no name.')+' ')+t('Nothing was changed. In Security you can let the agent ask again.')}
        if(notice.viaInbox) return {title:t('An agent wants to use a connection'),detail:t('“{name}” comes in through the inbox, with the token that you gave it.',{name:notice.agent??''})+' '+t('It gets nothing before your yes.')}
        return {title:t(notice.unclear?'A job for an agent was cut off':'An agent wants to change something'),detail:(notice.known&&notice.agent?t('“{name}”, an agent on this computer that you have let in.',{name:notice.agent}):notice.agent?t('It calls itself “{name}”.',{name:notice.agent}):t('It has given no name.'))
        +' '+t(notice.unclear?'Solum was stopped or could not go on while it did this, so it may have been done. Look before you allow it again.':'Nothing is changed before your yes.')}
      case 'forest_ask': return {title:t('An agent wants to read your memory'),detail:t(notice.onThisComputer?'“{name}” is an agent on this computer that you have let in.':notice.viaInbox?'“{name}” comes in through the inbox, with the token that you gave it.':'It calls itself “{name}”, and Solum cannot check that.',{name:notice.agent})
        +' '+t('It reads nothing until you allow it, and then only the pages that you choose.')}
      case 'passwords_locked': return {title:t('Solum cannot read its saved passwords'),detail:t(notice.windows?'Windows does not hand them over now. What needs a password waits. Everything else goes on.':'The keychain is locked, or the system is asking you in a window that may be behind this one. What needs a password waits. Everything else goes on.')}
      case 'connection_stopped': {
        const since=formatMoment(locale,notice.since)
        const missing={
          messages:()=>t('Messages there get no answer.'),
          calendar:()=>t('Nothing new has come in since {time}, so what you see of it can be out of date.',{time:formatMoment(locale,notice.lastRead??notice.since)}),
          service:()=>notice.parts?t('Out of reach now: {services}.',{services:notice.parts.join(', ')}):'',
          tools:()=>t('Its tools cannot be used until then.'),
        }[notice.of]()
        return {title:t(notice.cause==='sign_in'?'{name} no longer lets Solum in':'{name} is not working',{name:notice.name}),
          detail:[t(notice.cause==='sign_in'?'Since {time}. Only you can fix this.':'Since {time}. Solum goes on trying.',{time:since}),missing].filter(Boolean).join(' ')}
      }
      case 'channel_paused': return {title:t('Solum has paused in {name}',{name:notice.name}),detail:t('Messages and answers went back and forth very often there, so it may be talking with another program. It said so in the chat. Whoever writes there again after a minute goes on.')}
      case 'devices_elsewhere': return {title:t('Your devices cannot come in from this network'),detail:t('You have said yes to another one. In Connections you can say yes here too, if you trust this network.')}
      case 'budget': return {title:t(notice.usedUp?'This month’s budget is used up':'This month’s budget is running low'),
        detail:t('{spent} of {limit} reported so far.',{spent:formatCurrency(locale,notice.spentUsd),limit:formatCurrency(locale,notice.limitUsd)})}
      case 'limit': {
        const limit=notice.window?windowName(locale,notice.window):t('limit')
        return {title:t(notice.reached?'{model}: {limit} reached':'{model}: {limit} almost used up',{model:brandNameOf(notice.model),limit}),
          detail:[notice.usedPct===undefined?'':t('{percent}% used',{percent:formatNumber(locale,notice.usedPct)}),notice.resetsAt?t('resets {time}',{time:formatMoment(locale,notice.resetsAt)}):''].filter(Boolean).join(' · ')}
      }
      case 'disk_space': {
        const free = notice.freeBytes===undefined ? '' : t('{size} are free.',{size:formatBytes(locale,notice.freeBytes)})+' '
        return notice.paused ? {title:t('The disk is almost full, so Solum has stopped what can wait'),detail:free+t('No captures, new recordings, scheduled backups or indexes. Chats and notes go on. It starts again by itself once there is room.')}
          : {title:t('The disk is getting full'),detail:free+t('Make room soon. If it gets much less, Solum stops captures, new recordings and scheduled backups.')}
      }
      case 'new_models': return {title:notice.models.length===1?t('A new model is there: {model}',{model:notice.models[0]!.name}):t('New models are there: {count}',{count:formatNumber(locale,notice.models.length)}),
        detail:(notice.models.length===1?'':notice.models.map(({name})=>name).join(', ')+'. ')+t('Solum has changed nothing. You decide whether one is used.')}
    }
  }
}

/** Says to the view that a notice leads to which card it is about. */
export function pointAt(notice:Notice) {
  if (notice.kind==='forest_ask') openedAsk.set(notice.agentId)
  if (notice.kind==='connection_stopped') openedConnection.set({source:notice.source,account:notice.account})
}

/** The bell in the toolbar, and a small message when something new comes up while the app is open. `fresh` changes when the workspace was read again, and `ended` when work in the background has ended. */
export function NoticeCenter({fresh,ended,popups,memory,assistant,go}:{fresh:unknown; ended?:string; popups:boolean; /** The one in use, which is what the Memory view shows. */ memory:MemorySystemKind; assistant?:string; go:(...place:ReturnType<typeof placeOf>)=>void}) {
  const api = useApi()
  const {t,locale} = useI18n()
  const words = useWords(memory,assistant)
  const [notices,setNotices] = useState<Notice[]>([])
  const [unchecked,setUnchecked] = useState<NoticeList['unchecked']>([])
  const [open,setOpen] = useState(false)
  const [popup,setPopup] = useState<string[]>([])
  /** The pointer or the keyboard is on it, so it stays. */
  const [held,setHeld] = useState(false)
  const [error,setError] = useState('')
  /** The keychain is asked once more, and the person may have to answer it. */
  const [asking,setAsking] = useState(false)
  /** Whether the last look worked. Null before the first one. */
  const [read,setRead] = useState<boolean|null>(null)
  const known = useRef<Set<string>>(undefined)
  const asked = useRef(0)
  const mounted = useRef(true)
  const unread = useRef(new Set<string>())
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  /** Viewport place of the open panel. The toolbar traps stacking, so the panel is portaled to the document. */
  const [anchor,setAnchor] = useState<{top:number;end:number}>()
  const announce = useRef(popups)
  announce.current = popups
  const online = useOnline()
  const wasOnline = useRef(online)
  /** Consecutive looks that did not answer; the wait doubles while solumd is out of reach. */
  const failures = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** How long before the next look, shown while the last one failed. */
  const [wait, setWait] = useState(EVERY)

  function schedule(ms:number) {
    clearTimeout(timer.current)
    timer.current = setTimeout(()=>void load(),ms)
  }

  function take({notices:list,unchecked:away}:NoticeList) {
    // What was there when the app opened is behind the bell. Only what comes up later is announced.
    const before = known.current
    known.current = new Set([...before??[],...list.map(notice=>notice.id)])
    // While the user has these messages off, none is kept for later. The bell counts them all the same.
    const newlyFound = before ? list.filter(notice=>notice.kind!=='meeting_summary'&&notice.kind!=='due'&&notice.kind!=='task_waiting'&&!notice.seen&&!before.has(notice.id)).map(notice=>notice.id) : []
    unread.current = new Set(list.filter(notice=>!notice.seen).map(notice=>notice.id))
    // Keep an in-flight native delivery eligible across routine refreshes; only a removed/seen notice or unmount cancels it.
    void nativeNotices.observe(newlyFound.length>0,locale,()=>mounted.current&&newlyFound.some(id=>unread.current.has(id)),newlyFound)
    const added = announce.current ? newlyFound : []
    setNotices(list); setUnchecked(away)
    setPopup(shown=>[...added,...shown].filter(id=>list.some(notice=>notice.id===id&&!notice.seen)))
    // Automatic completion has its own durable announcement claim, separate from the read/unread bell.
    // This includes unnoticed success from a restart, but claims never send titles or transcripts to the OS.
    // What is due is claimed the same way, so what came due while Solum was off is told once when it starts.
    const completed=list.filter((notice):notice is Extract<Notice,{kind:'meeting_summary'|'due'}>=>(notice.kind==='meeting_summary'||notice.kind==='due'&&Date.now()-Date.parse(notice.at)<JUST_NOW)&&!notice.seen&&(!before||!before.has(notice.id)))
    for(const notice of completed){
      if(!announce.current&&!nativeNotices.enabled()) continue
      void (notice.kind==='due'?api.claimNotice(notice.id):api.claimMeetingNotice(notice.recordId)).then(({claimed})=>{
        if(!claimed||!mounted.current||!unread.current.has(notice.id))return
        void nativeNotices.observe(true,locale,()=>mounted.current&&unread.current.has(notice.id),[notice.id])
        if(announce.current)setPopup(shown=>[notice.id,...shown.filter(id=>id!==notice.id)])
      }).catch(()=>{})
    }
  }
  /** The notices are worked out by solumd on this computer, so they are looked at also when the browser is offline. */
  async function load() {
    const mine = ++asked.current
    // The app says itself when solumd is out of reach.
    try {
      const list = await api.notices()
      if (asked.current!==mine) return
      take(list); setRead(true); failures.current=0; setWait(EVERY); schedule(untilNext(list))
    } catch {
      if (asked.current!==mine) return
      setRead(false); failures.current+=1
      const ms=Math.min(EVERY*2**Math.min(failures.current-1,4),MOST)
      setWait(ms); schedule(ms)
    }
  }
  async function see(ids:string[]) {
    const mine = ++asked.current
    setError('')
    try {
      const list = await api.seeNotices(ids)
      if (asked.current!==mine) return
      take(list); setRead(true); failures.current=0; setWait(EVERY)
      // A look that was on its way is superseded by this answer and returns without scheduling: this one keeps the polling going.
      schedule(untilNext(list))
    } catch (e) {
      if (asked.current!==mine) return
      setError(errorMessage(e))
      // The look this one superseded will not schedule either, so the next look is still set.
      schedule(EVERY)
    }
  }
  async function askAgain(notice:Extract<Notice,{kind:'passwords_locked'}>) {
    setError(''); setAsking(true); setPopup([]); setOpen(true)
    try {
      const {answered,...list} = await api.askKeychainAgain()
      if (!mounted.current) return
      ++asked.current; take(list); setRead(true); schedule(EVERY)
      if (!answered) setError(t(notice.windows?'There is still no answer from Windows, so nothing has changed. Try again later.':'There is still no answer, so nothing has changed. Unlock the keychain and try again.'))
    } catch (e) {
      if (mounted.current) setError(errorMessage(e))
    } finally {
      if (mounted.current) setAsking(false)
    }
  }
  useEffect(()=>{ if (!popups) setPopup([]) },[popups])
  const newest = popup[0]
  useEffect(()=>{
    if (!newest) { setHeld(false); return }
    if (held) return
    const leave = setTimeout(()=>setPopup([]),POPUP_FOR)
    return ()=>clearTimeout(leave)
  },[newest,held])
  // The system notification says nothing of the notice, but this window knows which ones it was shown for. One that is still
  // there is opened at once. For several, or one that is over or of another workspace, the list is.
  const tapped = useRef<(about:readonly string[])=>void>(undefined)
  tapped.current = about => {
    const notice = about.length===1 ? notices.find(({id})=>id===about[0]) : undefined
    // What somebody has open stays there, with all that is written in it.
    if (notice&&!document.querySelector('dialog[open]')) follow(notice); else { setOpen(true); setPopup([]) }
    void showWindow()
  }
  useEffect(()=>nativeNotices.onTap(about=>tapped.current?.(about)),[])
  useEffect(()=>{ void load() },[fresh,ended])
  useEffect(()=>{ mounted.current=true; return ()=>{ mounted.current=false; ++asked.current; clearTimeout(timer.current) } },[])
  // When the connection comes back after a failed look, try again at once instead of waiting out the backoff.
  useEffect(()=>{
    if (online && !wasOnline.current && read===false) void load()
    wasOnline.current = online
  },[online])
  useEffect(()=>{
    if (!open) return
    const outside = (event:PointerEvent) => {
      const target = event.target as Node
      if (!root.current?.contains(target) && !panel.current?.contains(target)) setOpen(false)
    }
    const escape = (event:KeyboardEvent) => { if (event.key==='Escape') setOpen(false) }
    document.addEventListener('pointerdown',outside); document.addEventListener('keydown',escape)
    return ()=>{ document.removeEventListener('pointerdown',outside); document.removeEventListener('keydown',escape) }
  },[open])
  useLayoutEffect(()=>{
    if (!open) { setAnchor(undefined); return }
    const place = () => {
      const rect = root.current?.getBoundingClientRect()
      if (!rect) return
      const rtl = getComputedStyle(document.documentElement).direction==='rtl'
      const width = Math.min(380, window.innerWidth-24)
      const end = rtl ? rect.left : window.innerWidth-rect.right
      setAnchor({ top: rect.bottom+8, end: Math.max(12, Math.min(end, window.innerWidth-width-12)) })
    }
    place()
    const watch = typeof ResizeObserver==='undefined' ? undefined : new ResizeObserver(place)
    if (root.current) watch?.observe(root.current)
    const toolbar = root.current?.closest('.unified-toolbar')
    if (toolbar) watch?.observe(toolbar)
    window.addEventListener('resize',place)
    return ()=>{ watch?.disconnect(); window.removeEventListener('resize',place) }
  },[open])
  function follow(notice:Notice,recordId?:string) {
    // Only its own button asks the keychain again.
    if (notice.kind==='passwords_locked') { setOpen(true); setPopup([]); return }
    pointAt(notice)
    // Several that came together are in the list, each with a way to its record.
    if (notice.kind==='due'&&notice.records.length!==1&&!recordId) { setPopup([]);setOpen(true);return }
    setOpen(false); setPopup([])
    if (recordId) go(pageOf(notice),recordId); else go(...placeOf(notice))
    // The Memory view does not show a page of another memory, so the user has not seen it by going there.
    if (!notice.seen&&!(notice.kind==='proposal'&&notice.system!==memory)) void see([notice.id])
    // Before the settings are drawn, which look for it then.
    if (notice.kind==='new_models') openedModels.set()
  }

  const action = (notice:Notice) => {
    if (notice.kind==='passwords_locked') return <button className="btn" disabled={asking} onClick={()=>void askAgain(notice)}>{t('Try again')}</button>
    const name = notice.kind==='due'&&notice.records.length!==1?'Show them':actions[pageOf(notice)]
    return <button className="btn" aria-label={name==='Open'?t('Open: {title}',{title:words(notice).title}):undefined} onClick={()=>follow(notice)}>{t(name)}</button>
  }
  const unseen = notices.filter(notice=>!notice.seen)
  const asks = notices.filter(waitsForYes), news = notices.filter(notice=>!waitsForYes(notice))
  const list = (shown:Notice[]) => <ul>{shown.map(notice=>{
    const {title,detail} = words(notice), several = notice.kind==='due'&&notice.records.length!==1&&notice.records
    return <li key={notice.id} data-seen={notice.seen}>
      <strong>{title}</strong>{several?<ul>{several.map(one=><li key={one.id}><button className="text-left hover:text-accent break-words" onClick={()=>follow(notice,one.id)}>{[one.title,dueTime(one.due,locale)].filter(Boolean).join(' · ')}</button></li>)}</ul>
        :<p className="break-words line-clamp-3">{detail}</p>}{notice.kind==='disk_space'&&<SpaceUsed/>}
      <div className="flex items-center gap-2"><span className="muted me-auto">{stamp(notice.at,locale)}</span>
        {!notice.seen && <button className="btn" aria-label={t('Mark as seen: {title}',{title})} onClick={()=>void see([notice.id])}>{t('Mark as seen')}</button>}
        {!several && action(notice)}</div>
    </li>
  })}</ul>
  const first = popups&&!open ? notices.find(notice=>notice.id===newest) : undefined
  return <div className="notices" ref={root}>
    <button className="icon" aria-expanded={open} title={t('Notices')} aria-label={unseen.length?t('Notices, {count} new',{count:unseen.length}):t('Notices')} onClick={()=>{setOpen(!open);setPopup([])}}>
      <Bell/>{!!unseen.length && <span className="notice-count" aria-hidden="true">{unseen.length>99?'99+':unseen.length}</span>}</button>
    {open && createPortal(<section ref={panel} className="notice-panel" aria-label={t('Notices')} style={anchor?{top:anchor.top,insetInlineEnd:anchor.end}:undefined}>
      <header className="flex items-center gap-2"><h2 className="me-auto">{t('Notices')}</h2>
        {!!unseen.length && <button className="btn" onClick={()=>void see(unseen.map(notice=>notice.id))}>{t('Mark all as seen')}</button>}</header>
      {error && <p role="alert">{error}</p>}
      {!read && <p className="muted">{read===null ? t('Loading…') : notices.length ? t('Solum could not look again just now, so this can be out of date.')
        : t('Solum could not look for notices. It tries again in {minutes} min.',{minutes:Math.max(1,Math.round(wait/60_000))})}</p>}
      {!!unchecked.length && <p className="muted">{t('Not looked at, because it is out of reach: {memories}.',{memories:unchecked.map(kind=>memoryNames[kind]).join(', ')})}</p>}
      {asks.length>0 && <><h3>{t('Waits for your yes')}</h3>{list(asks)}{news.length>0 && <h3>{t('News')}</h3>}</>}
      {notices.length ? news.length>0&&list(news) : read && !unchecked.length && <p className="muted">{t('Nothing needs you.')}</p>}
    </section>, document.body)}
    {createPortal(<div role="status">{first && <div className="notice-popup" onMouseEnter={()=>setHeld(true)} onMouseLeave={()=>setHeld(false)} onFocus={()=>setHeld(true)} onBlur={()=>setHeld(false)}>
      <div className="min-w-0 flex-1"><strong>{words(first).title}</strong><p className="break-words line-clamp-3">{words(first).detail}</p>
        {popup.length>1 && <p className="muted">{t('And {count} more',{count:popup.length-1})}</p>}</div>
      {action(first)}
      <button className="icon" aria-label={t('Close')} onClick={()=>setPopup([])}><X/></button>
    </div>}</div>, document.body)}
  </div>
}

/** For the first screen, which shows the latest of them. */
export { useWords }
