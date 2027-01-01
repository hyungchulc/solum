// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type SchedulerJob, type SchedulerRunRecord } from './api'
import { EvalHistory } from './components/EvalHistory'
import { initializeI18n } from './i18n'

const job=(type:SchedulerJob['type']):SchedulerJob=>({id:type,name:type,type,schedule:'0 3 * * *',owner:'solum_daemon',enabled:true,description:''})
const run=(id:string,metrics:SchedulerRunRecord['metrics'],more:Partial<SchedulerRunRecord>={}):SchedulerRunRecord=>
  ({id,jobId:'retrieval_eval',jobName:'',jobType:'retrieval_eval',owner:'solum_daemon',startedAt:'',finishedAt:'2026-12-2'+id+'T10:00:00Z',status:'ok',summary:'Run '+id,metrics,...more})
const jobs=[job('retrieval_eval'),job('answer_eval'),job('brief')]
beforeEach(()=>{vi.spyOn(api,'retrievalQuestions').mockResolvedValue({questions:[]});localStorage.clear();act(()=>initializeI18n().setPreference('en'))})
afterEach(()=>{cleanup();vi.restoreAllMocks()})

it('shows the scores of the last runs, and leaves runs without one out of the chart',async()=>{
  const get=vi.spyOn(api,'jobRuns').mockResolvedValue({runs:[
    run('5',{},{status:'error',summary:'Out of reach'}),run('4',{cases:0,top1Pct:0,top3Pct:0,hit5Pct:0}),
    run('3',{cases:12,top1Pct:75,top3Pct:91.67,hit5Pct:100,fromCases:4,leftOut:1}),run('2',{},{summary:'Skipped.'}),run('1',{cases:8,top1Pct:50,top3Pct:50,hit5Pct:50}),
  ]})
  const {container}=render(<EvalHistory jobs={jobs} latest="5"/>)
  expect(await screen.findByRole('group',{name:'Top 1 over the last runs'})).toBeTruthy()
  // The latest score belongs to the summary cards above; the details add only history, never a second headline.
  expect(screen.queryByText('Latest score:')).toBeNull()
  expect(container.querySelector('strong')).toBeNull()
  expect(get).toHaveBeenCalledExactlyOnceWith('retrieval_eval',20)
  expect(screen.getByRole('group',{name:'Top 1 over the last runs'})).toBeTruthy()
  // The score trend chart is not hidden from assistive tech: its own All scores table sits beside it as before.
  const trend=screen.getByRole('group',{name:'Top 1 over the last runs'})
  expect(trend.querySelector('[aria-hidden="true"]')).toBeNull()
  expect(trend.querySelector('[role="application"][tabindex="0"]')).toBeTruthy()
  expect(container.querySelectorAll('.recharts-line-dots > *')).toHaveLength(2)
  // The table says all of it, also for those who cannot see the chart.
  const rows=screen.getAllByRole('row').slice(1).map(row=>within(row).getAllByRole('cell').slice(1).map(cell=>cell.textContent))
  expect(rows).toEqual([
    ['Failed','—','—','—','—','—','—','Out of reach'],['Nothing to test','—','—','—','0','—','—','Run 4'],['Scored','75%','91.67%','100%','12','4','1','Run 3'],
    ['Skipped','—','—','—','—','—','—','Skipped.'],['Scored','50%','50%','50%','8','—','—','Run 1']])
  // The score is from an earlier run than the last one.
  expect(screen.getByText(/^The latest run has no score: Failed, Dec 25/)).toBeTruthy()
  expect(screen.queryByText(/Solum Local writes these answers/)).toBeNull()
})

it('changes to the other eval without mixing the two, and reads again after a run',async()=>{
  const waiting:Record<string,()=>void>={}
  const get=vi.spyOn(api,'jobRuns').mockImplementation(id=>new Promise(resolve=>{waiting[id]=()=>resolve({runs:id==='answer_eval'?[run('1',{cases:3,groundedPct:66.67,untrustedRejected:7,provenanceChecks:7}),run('0',{cases:0,groundedPct:0,untrustedRejected:7,provenanceChecks:7})]:[run('2',{cases:3,top1Pct:10,top3Pct:20,hit5Pct:30})]})}))
  const {rerender}=render(<EvalHistory jobs={jobs} latest="1"/>)
  fireEvent.click(screen.getByRole('radio',{name:'Answer Eval'}))
  await act(async()=>waiting.retrieval_eval())
  expect(screen.queryByText('10%')).toBeNull()
  await act(async()=>waiting.answer_eval())
  expect(screen.getAllByRole('row').some(row=>row.textContent?.includes('66.67%'))).toBe(true)
  expect(screen.queryByText(/The latest run has no score/)).toBeNull()
  expect(screen.getByText(/not how a model or your rules did/)).toBeTruthy()
  expect(screen.getAllByRole('row').slice(1).map(row=>within(row).getAllByRole('cell').slice(1,6).map(cell=>cell.textContent))).toEqual([['Scored','66.67%','3','7','7'],['Nothing to test','—','0','7','7']])
  // One run is no trend yet.
  expect(screen.queryByRole('group',{name:/over the last runs/})).toBeNull()
  rerender(<EvalHistory jobs={jobs} latest="2"/>)
  expect(get).toHaveBeenCalledTimes(3)
  expect(screen.getAllByRole('row').some(row=>row.textContent?.includes('66.67%'))).toBe(true)
})

it('says when there is nothing to show',async()=>{
  const get=vi.spyOn(api,'jobRuns').mockResolvedValueOnce({runs:[]}).mockResolvedValueOnce({runs:[run('1',{},{summary:'Skipped.'})]}).mockRejectedValueOnce(new Error('Not running'))
  const {rerender,container}=render(<EvalHistory jobs={jobs} latest="1"/>)
  expect(await screen.findByText('No evaluations yet')).toBeTruthy()
  rerender(<EvalHistory jobs={jobs} latest="2"/>); expect(await screen.findByText('None of these runs has a score.')).toBeTruthy()
  rerender(<EvalHistory jobs={jobs} latest="3"/>); expect((await screen.findByRole('alert')).textContent).toBe('Not running')
  rerender(<EvalHistory jobs={[job('brief')]} latest="3"/>); expect(container.textContent).toBe(''); expect(get).toHaveBeenCalledTimes(3)
})

it('shows what the search is asked and which of it was not found, and asks a model only once it is picked',async()=>{
  const models=[{id:'solum-local',name:'Solum Local',kind:'builtin',available:true},{id:'claude',name:'Claude',kind:'cli',available:true},{id:'auto',name:'Auto',kind:'builtin',available:true},{id:'ollama/a',name:'a (Ollama)',kind:'local',available:true}] as Bootstrap['models']
  const base={path:'03-mtm/heron.md',system:'memory-forest',otherLanguage:false,askedAt:'2026-12-29T01:00:00Z'}
  vi.mocked(api.retrievalQuestions).mockResolvedValue({questions:[
    {...base,id:'a',question:'Which tree has the nest?',madeBy:'claude',rank:1},{...base,id:'b',question:'방향타는 어디에서 사나요?',madeBy:'claude',rank:0,otherLanguage:true},{...base,id:'c',question:'When does it fly?',caseId:'k',leftOut:'changed'}]})
  vi.spyOn(api,'jobRuns').mockResolvedValue({runs:[]})
  const pick=vi.fn(async()=>{}), remove=vi.spyOn(api,'deleteRetrievalQuestion').mockResolvedValue({deleted:true})
  const {rerender}=render(<EvalHistory jobs={jobs} models={models} pickQuestionModel={pick}/>)
  const list=within(await screen.findByRole('region',{name:'Questions for the search'}))
  await list.findByText('Which tree has the nest?')
  expect(list.getAllByRole('listitem').map(item=>item.querySelector('span')!.textContent)).toEqual(['Found at place 1','Not found','Left out, because its page has changed'])
  expect(list.getByText(/^03-mtm\/heron\.md · Written by Claude · In another language than the page · /)).toBeTruthy()
  // What goes out is said before anybody is picked, and nobody who picks for each request can be.
  expect(list.getByText(/gets the text of up to 12 pages/)).toBeTruthy()
  const who=list.getByLabelText<HTMLSelectElement>('Who writes the questions')
  expect([who.value,[...who.options].map(({value})=>value)]).toEqual(['',['','claude','ollama/a']])
  await act(async()=>{fireEvent.change(who,{target:{value:'ollama/a'}})})
  expect(pick).toHaveBeenCalledExactlyOnceWith('ollama/a')
  rerender(<EvalHistory jobs={jobs} models={models} questionModel="ollama/a" pickQuestionModel={pick}/>)
  expect(list.getByText(/Nothing leaves this computer when it runs/)).toBeTruthy()
  // That of a saved case goes with the case.
  expect(list.queryByRole('button',{name:'Delete When does it fly?'})).toBeNull()
  fireEvent.click(list.getByRole('button',{name:'Delete Which tree has the nest?'}))
  await act(async()=>{fireEvent.click(list.getByRole('button',{name:'Delete'}))})
  expect(remove).toHaveBeenCalledExactlyOnceWith('a')
  expect(list.queryByText('Which tree has the nest?')).toBeNull()
})
