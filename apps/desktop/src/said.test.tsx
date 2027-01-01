// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, apiOf, showWorkspace, type Bootstrap, type EvaluatedDashboard, type Conversation } from './api'
import { DashboardPicker } from './components/Dashboard'
import { errorMessage } from './components/ui'
import { HomeView } from './components/HomeView'
import { mockHome } from './homeTestFixture'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { OnboardingModal } from './components/OnboardingModal'
import { initializeI18n } from './i18n'

beforeEach(()=>{ localStorage.clear(); act(()=>initializeI18n().setPreference('ko')) })
afterEach(()=>{ cleanup(); vi.restoreAllMocks(); act(()=>initializeI18n().setPreference('en')) })

const list = (id:string,title:string) => ({id,title,kind:'record_list' as const,records:[],query:{}})
const ids = ['tasks','overdue','completion','progress','projects','events']
const board = (drawnBySolum?:true) => ({dashboard:{id:'d',title:'Workspace overview',drawnBySolum},widgets:ids.map(id=>list(id,'Projects')),evaluatedAt:''}) as unknown as EvaluatedDashboard

it('translates the titles of a dashboard that Solum drew, and no others',()=>{
  const {rerender} = render(<DashboardPicker boards={[board(true)]} records={[]}/>)
  expect(screen.getAllByRole('heading',{name:'프로젝트'})).toHaveLength(6); expect(screen.getByRole('option',{name:'작업 공간 한눈에 보기'})).toBeTruthy()
  // The same parts and names from an agent, or from a version that did not say who drew it.
  rerender(<DashboardPicker boards={[board()]} records={[]}/>)
  expect(screen.getAllByRole('heading',{name:'Projects'})).toHaveLength(6); expect(screen.getByRole('option',{name:'Workspace overview'})).toBeTruthy()
})

it('translates what Solum Local says, but neither the notes it quotes nor another model',async()=>{
  const conversation = {id:'a',title:'a',onDevice:false} as Conversation
  const home=mockHome('key'),send=home.ask
  const answer = async(modelUsed:string)=>{
    send.mockImplementationOnce(async req=>home.accept(req,{reply:'From your workspace\n\n- It is not available.',modelUsed,contextSnippets:[],conversation,routing:{task:'chat',reason:'First available in your list for chat.',skipped:[]}}))
    fireEvent.change(screen.getByRole('textbox',{name:'Solum에게 메시지 보내기'}),{target:{value:'?'}})
    await act(async()=>{ fireEvent.click(screen.getByRole('button',{name:'메시지 보내기'})) })
  }
  render(<HomeView data={{settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',models:[{id:'claude',name:'Claude',kind:'cli',available:true,note:''}],conversations:[],evaluatedDashboards:[],records:[]} as unknown as Bootstrap} refresh={async()=>{}} visible picked="" defaultModel="claude" selectModel={()=>{}}/>)
  await waitFor(()=>expect((screen.getByRole('combobox',{name:'채팅 모델'}) as HTMLSelectElement).disabled).toBe(false))
  await answer('solum-local')
  expect(screen.getByText('작업 공간에서 찾은 내용')).toBeTruthy(); expect(screen.getByText('It is not available.')).toBeTruthy()
  expect(screen.getByText(/목록에서 채팅에 쓸 수 있는 첫 모델입니다\./)).toBeTruthy()
  await answer('claude')
  expect(screen.getByText('From your workspace')).toBeTruthy()
})

it('keeps what solumd sent in an error, and shows it in the language of the moment',async()=>{
  const text = {key:'A view needs a name of at most {count} characters.',params:{count:80}}
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:'A view needs a name of at most 80 characters.',text}),{status:400})))
  showWorkspace('key')
  const error = await apiOf('key').notices().then(()=>undefined,(e:Error)=>e)
  vi.unstubAllGlobals()
  expect(error!.message).toBe('A view needs a name of at most 80 characters.')
  expect(errorMessage(error)).toBe('보기 이름은 1자 이상 80자 이하여야 합니다.')
  act(()=>initializeI18n().setPreference('en')); expect(errorMessage(error)).toBe(error!.message)
  act(()=>initializeI18n().setPreference('ko')); expect(errorMessage(new Error('The title must not be empty.'))).toBe('The title must not be empty.')
})

it('translates the notes about models, with their names as they are',async()=>{
  HTMLDialogElement.prototype.showModal ??= () => {}; HTMLDialogElement.prototype.close ??= () => {}
  const model = (id:string,note:string,available=true) => ({id,name:id,kind:id.startsWith('ollama/')?'local':'cli',available,note})
  const show = (models:unknown[]) => {
    vi.spyOn(api,'onboarding').mockResolvedValue({connections:{clis:[],ollama:{installed:false,running:false,modelCount:0,note:'Command unavailable on PATH.'},agents:[],inboxOpen:false,signInChecked:false}})
    render(<OnboardingModal data={{models,memoryStatuses:[],activeMemorySystem:'memory-forest',workspaceKey:'key',settings:{models:{routingMode:'auto',defaultProvider:'solum-local',providerPriority:['ollama/local']},privacy:{telemetryAsked:false,telemetryShare:false}},exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}}} as unknown as Bootstrap} refresh={async()=>{}} defaultModel="auto" close={()=>{}}/>)
  }
  show([{...model('ollama/local','Runs on this computer.'),name:'Local (Ollama)'},model('auto','Picks for each message and says why. It may ask Claude, Runs on this computer. (Ollama).'),
    model('claude','Runs through the claude command, with the account signed in there. It receives your message and matching notes.'),
    model('new','A note from a newer Solum.')])
  expect(screen.getByText('메시지마다 모델을 고르고 이유를 알려줍니다. 사용할 수 있는 모델: Local (Ollama).')).toBeTruthy()
  expect(screen.getByText('claude 명령과 그 명령에 로그인된 계정으로 실행됩니다. 메시지와 관련 메모가 전달됩니다.')).toBeTruthy()
  expect(screen.getByText('A note from a newer Solum.')).toBeTruthy()
  cleanup()
  // A saved mode stays visible, but a notice supplied by unverified program inventory is not used.
  show([model('auto','None of the models Auto may ask is available.',false), model('claude','Runs through the claude command.',true), model('codex','Runs through the codex command.',true)])
  expect(screen.queryByText('자동 선택에 쓸 수 있는 모델이 없습니다.')).toBeNull()
})
