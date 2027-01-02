// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {ChatAnswer} from './components/ChatAnswer'
import {homeTurnFixture} from './homeTestFixture'
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const name=(id:string)=>id
it('renders a normal answer first, copy, and closed metadata without routing strips',()=>{
  const turn=homeTurnFixture('Hello',{reply:'Hi!',routing:{task:'chat',mode:'manual',reason:'Chosen by you.',skipped:[]},context:['private fixture source']})
  const {container}=render(<ChatAnswer answer={turn} modelName={name}/>)
  expect(screen.getByText('Hi!')).toBeTruthy()
  expect(screen.getByRole('button',{name:'Copy answer'})).toBeTruthy()
  const details=container.querySelector<HTMLDetailsElement>('.chat-answer-details')!
  expect(details.open).toBe(false)
  expect(container.querySelector('.routing-rationale')?.closest('details')).toBe(details)
  fireEvent.click(details.querySelector('summary')!)
  expect(details.open).toBe(true)
  expect(within(details).getByText('Chosen by you.',{exact:false})).toBeTruthy()
})
it('makes only matched prose citations interactive, focuses the exact receipt and preserves web link',()=>{
  const at='2026-12-01T00:00:00Z'
  const turn=homeTurnFixture('Hello',{reply:'**[R1]** [M1] [1] [R99] `[R1]` [R1](https://example.test/)',recordContext:{sources:[{recordId:'r',type:'note',title:'Record fixture',at,updatedAt:at,cited:true}]},memoryContext:{revision:'1',sources:[{system:'memory-forest',instance:'i',path:'a.md',line:1,title:'Memory fixture'}]},web:{searched:['fixture'],pages:[{number:1,cited:true,title:'Web fixture',url:'https://example.test/web'}]}})
  const {container}=render(<ChatAnswer answer={turn} modelName={name}/>)
  const details=container.querySelector<HTMLDetailsElement>('.chat-answer-details')!
  expect(details.open).toBe(false)
  expect(screen.queryByRole('button',{name:'[R99]'})).toBeNull()
  expect(container.querySelector('code')?.textContent).toBe('[R1]')
  for(const label of ['[R1]','[M1]','[1]']){
    fireEvent.click(screen.getByRole('button',{name:label}))
    expect(details.open).toBe(true)
    expect(document.activeElement?.getAttribute('data-chat-citation')).toBe(label)
  }
  expect(screen.getByRole('link',{name:'Web fixture'}).getAttribute('href')).toBe('https://example.test/web')
})
it('does not hide an uncertain tool outcome or source-less search warning',()=>{
  const turn=homeTurnFixture('Hello',{reply:'Answer',web:{searched:['fixture'],pages:[]},tools:[{server:'Fixture',tool:'write',input:{},outcome:'failed',text:'Fixture failure'}]})
  const {container}=render(<ChatAnswer answer={turn} modelName={name}/>)
  const details=container.querySelector<HTMLDetailsElement>('.chat-answer-details')!
  expect(details.open).toBe(false)
  expect(container.querySelectorAll('.chat-answer-warning')).toHaveLength(2)
  expect(container.querySelector('.chat-answer-warning')?.closest('details')).toBeNull()
})

it('shows who answers with the chosen name and icon, and the model beside it',()=>{
  const turn=homeTurnFixture('Hello',{reply:'Hi!',modelUsed:'claude'})
  const {container,rerender}=render(<ChatAnswer answer={turn} modelName={()=>'Claude'} identity={{assistantName:'Mochi',assistantIcon:'rabbit'}}/>)
  const header=container.querySelector('.chat-answer-header')!
  expect(header.querySelector('[data-assistant-icon]')?.getAttribute('data-assistant-icon')).toBe('rabbit')
  expect(header.textContent).toBe('Mochi·Claude')
  rerender(<ChatAnswer answer={turn} modelName={()=>'Claude'}/>)
  expect(container.querySelector('.chat-answer-header')?.textContent).toBe('Claude')
  expect(screen.queryByRole('button',{name:'Ask again'})).toBeNull()
})

it('says below the answer of a Task whose work it was put together from, and leads to its record',()=>{
  const open=vi.fn(),workers=[{role:'Prices',thinking:'high',model:'claude/sonnet',place:'Claude',state:'done'},{role:'Reviews',model:'codex',place:'Codex',/* as receipts of earlier versions have it */state:'unclear' as unknown as 'interrupted'},{role:'Maps',model:'ollama/gemma',place:'here',state:'done'}] as const
  const view=(told:object,reply='One answer')=><ChatAnswer answer={homeTurnFixture('',{reply,tools:[{server:'Solum',tool:'task_results',input:{},outcome:'answered',text:'',taskAnswer:{runId:'run',recordId:'task',title:'Compare hotels',workers:[...workers],...told}}]})} modelName={name} onOpenRecord={open}/>
  const {rerender,container}=render(view({model:'claude'}))
  expect(container.textContent).toContain('Put together from the work of Claude, gemma. Open task in One DB')
  fireEvent.click(screen.getByRole('button',{name:'Open task in One DB'}));expect(open).toHaveBeenCalledExactlyOnceWith('task')
  expect(container.querySelector('.chat-answer-details')).toBeNull()
  // The line stands below an answer, so it has the language of that and not of the app.
  rerender(view({model:'claude'}, '호텔 세 곳을 비교했습니다.'));expect(container.textContent).toContain('Claude, gemma의 결과를 하나로 정리했습니다.')
  // What came of one worker, or was only listed, was put together by nobody.
  rerender(view({why:'no_answer'}));expect(container.textContent).not.toContain('Put together')
})
