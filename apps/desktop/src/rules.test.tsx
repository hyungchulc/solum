// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_RULES_LENGTH as CORE_LIMIT, TASK_SCOPES } from '../../../packages/core/src/models/harness'
import { canAsk, detectAvailableModels } from '../../../packages/core/src/models/providers'
import { api, type Bootstrap, type HarnessVersion, type StorageAudit } from './api'
import { RulesView } from './components/RulesView'
import { formatBytes, StoragePanel } from './components/StoragePanel'
import { initializeI18n } from './i18n'
import { MAX_RULES_LENGTH, RULE_TASKS, ruleScopes } from './rules'
import { RulesUsed } from './components/RulesUsed'

const models=[
  {id:'solum-local',name:'Solum Local',kind:'builtin',available:true,note:''},{id:'claude',name:'Claude',kind:'cli',available:true,note:''},
  {id:'ollama/small',name:'Small',kind:'local',available:true,note:''},{id:'auto',name:'Auto',kind:'builtin',available:true,note:''},
] as Bootstrap['models']
let stored:HarnessVersion[]
const version=(id:number,scope:string,text:string):HarnessVersion=>({id,scope,text,savedAt:`2026-12-2${id}T10:00:00Z`})
beforeEach(()=>{
  window.matchMedia=vi.fn(()=>Object.assign(new EventTarget(),{matches:false})) as unknown as typeof window.matchMedia
  localStorage.clear();act(()=>initializeI18n().setPreference('en'))
  stored=[version(1,'global','Be brief.'),version(2,'global','Be kind.')]
  const of=(scope:string)=>stored.filter(item=>item.scope===scope).reverse()
  const add=(scope:string,text:string)=>{const next=version(stored.length+1,scope,text.trim());stored.push(next);return {version:next}}
  vi.spyOn(api,'rules').mockImplementation(async()=>({rules:[...new Set(stored.map(item=>item.scope))].map(scope=>of(scope)[0]).filter(item=>item.text)}))
  vi.spyOn(api,'ruleVersions').mockImplementation(async scope=>({versions:of(scope)}))
  vi.spyOn(api,'saveStandingRules').mockImplementation(async(scope,text)=>add(scope,text))
  vi.spyOn(api,'restoreRules').mockImplementation(async id=>{const old=stored.find(item=>item.id===id)!;return add(old.scope,old.text)})
  vi.spyOn(api,'previewRules').mockImplementation(async(model,draft,task)=>({prompt:model+' '+JSON.stringify(draft)+(task?' '+task:'')}))
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const button=(name:string|RegExp)=>screen.getByRole('button',{name}) as HTMLButtonElement
const click=async(name:string|RegExp)=>act(async()=>{fireEvent.click(button(name))})
const box=()=>screen.getByRole('textbox') as HTMLTextAreaElement
const write=(value:string)=>fireEvent.change(box(),{target:{value}})

describe('Rules',()=>{
  const view=(visible=true)=><RulesView data={{models} as Bootstrap} refresh={async()=>{}} visible={visible}/>
  const open=async()=>{const result=render(view());await waitFor(()=>expect(box().value).toBe('Be kind.'));return result}

  it('offers what solumd accepts rules for',()=>{
    expect(MAX_RULES_LENGTH).toBe(CORE_LIMIT)
    expect(ruleScopes(models,['codex'])).toEqual(['global','claude','ollama','ollama/small','codex'])
    expect(ruleScopes(models.slice(0,1),['task:coding'])).toEqual(['global'])
    const pickle={...models[0],id:'opencode/big-pickle',name:'Big Pickle (OpenCode)'}
    expect(ruleScopes([pickle],[])).toEqual(['global','opencode','opencode/big-pickle'])
    expect(['opencode',pickle.id].every(canAsk)).toBe(true)
    expect(RULE_TASKS.map(([scope])=>scope).sort()).toEqual([...TASK_SCOPES].sort())
  })
  it('knows the same commands as solumd',async()=>{
    const known=(await detectAvailableModels()).filter(model=>model.kind==='cli')
    // When OpenCode is ready the inventory lists concrete models in place of the program row.
    const scopes = known.flatMap(({id}) => id.startsWith('opencode/') ? ['opencode', id] : [id])
    expect(ruleScopes(known,[])).toEqual(['global',...new Set(scopes.filter(canAsk))])
  })
  it('saves only what changed and keeps text that is not saved, per model and across views',async()=>{
    const {rerender}=await open()
    write(' Be kind.\n');expect(button('Save rules').disabled).toBe(true)
    write('Be exact.');fireEvent.click(screen.getByRole('radio',{name:/^Claude/}));await waitFor(()=>expect(box().value).toBe(''))
    write('Use lists.');await click('Save rules');expect(api.saveStandingRules).toHaveBeenCalledExactlyOnceWith('claude','Use lists.')
    expect(box().value).toBe('Use lists.');expect(button('Save rules').disabled).toBe(true)
    rerender(view(false));rerender(view())
    fireEvent.click(screen.getByRole('radio',{name:/^Every model/}));expect(box().value).toBe('Be exact.')
    await click('Undo changes');expect(box().value).toBe('Be kind.')
  })
  it('previews with the changes and drops a preview that is out of date',async()=>{
    await open();write('Be exact.');await click('Show')
    expect(screen.getByText('claude {"global":"Be exact."}')).toBeTruthy()
    write('Be exact!');expect(screen.queryByText(/^claude \{/)).toBeNull()
  })
  it('has rules for a kind of message, and previews them with a model',async()=>{
    await open();fireEvent.click(screen.getByRole('radio',{name:/^Coding/}));await waitFor(()=>expect(box().value).toBe(''))
    write('Show the code.');await click('Save rules');expect(api.saveStandingRules).toHaveBeenCalledExactlyOnceWith('task:coding','Show the code.')
    const kind=screen.getByRole('combobox',{name:'Kind of message to preview'})
    fireEvent.change(kind,{target:{value:'task:coding'}});await click('Show');expect(screen.getByText('claude {} coding')).toBeTruthy()
    fireEvent.change(kind,{target:{value:'task:local_private'}});expect(screen.queryByText('claude {} coding')).toBeNull()
    await click('Show');expect(api.previewRules).toHaveBeenLastCalledWith('claude',{},'local_private')
  })
  it('shows what an answer was written with once it is opened',async()=>{
    const used=vi.spyOn(api,'usedRules').mockResolvedValue({versions:[version(1,'global','Be brief.'),version(3,'task:coding','Show the code.')]})
    const {container}=render(<RulesUsed ids={[1,3]} models={models}/>);const details=container.querySelector('details')!
    expect(screen.getByText('Your rules in this answer (2)')).toBeTruthy();expect(used).not.toHaveBeenCalled()
    await act(async()=>{details.open=true;fireEvent(details,new Event('toggle'))})
    expect(used).toHaveBeenCalledExactlyOnceWith([1,3]);expect(screen.getByText('Show the code.')).toBeTruthy();expect(screen.getByText(/Rules for Coding/)).toBeTruthy()
  })
  it('drops a preview when the rules changed in another window, also one on its way',async()=>{
    const {rerender}=await open();fireEvent.click(screen.getByRole('radio',{name:/^Claude/}));write('Use lists.')
    await click('Show');expect(screen.getByText(/^claude \{/)).toBeTruthy()
    rerender(view(false));rerender(view());await act(async()=>{});expect(screen.getByText(/^claude \{/)).toBeTruthy()
    stored.push(version(3,'global','Be careful.'));rerender(view(false));rerender(view())
    await waitFor(()=>expect(screen.queryByText(/^claude \{/)).toBeNull());expect(box().value).toBe('Use lists.')
    let finish=(_:{prompt:string})=>{};vi.mocked(api.previewRules).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    await click('Show');stored.push(version(4,'global','Be quick.'));rerender(view());await waitFor(()=>expect(api.rules).toHaveBeenCalledTimes(5))
    await act(async()=>finish({prompt:'too late'}));expect(screen.queryByText('too late')).toBeNull()
  })
  it('restores a version, but not over changes',async()=>{
    await open();const restore=()=>button(/^Restore the version of/)
    write('Be exact.');expect(restore().disabled).toBe(true)
    await click('Undo changes');await act(async()=>{fireEvent.click(restore())})
    expect(api.restoreRules).toHaveBeenCalledExactlyOnceWith(1);await waitFor(()=>expect(box().value).toBe('Be brief.'))
  })
  it('says right above the box that Solum\'s built-in instructions apply even when the box is empty', async () => {
    await open()
    const notice = screen.getByText("Solum's built-in instructions always apply, even when the rules box is empty. They are built into Solum and cannot be edited here; the rules you write below are added to them.")
    expect(notice.className).toContain('rules-builtin')
    expect(notice.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('wraps every model scope instead of clipping the last models at any width', async () => {
    const many = [...models, ...['codex', 'grok', 'agy', 'opencode'].map(id => ({ id, name: id, kind: 'cli', available: true, note: '' })),
      { id: 'opencode/big-pickle', name: 'DeepSeek V4.1 Flash (OpenCode)', kind: 'cli', available: true, note: '' }] as Bootstrap['models']
    vi.spyOn(api, 'rules').mockResolvedValue({ rules: [] })
    vi.spyOn(api, 'ruleVersions').mockResolvedValue({ versions: [] })
    render(<RulesView data={{ models: many } as Bootstrap} refresh={async () => {}} visible/>)
    const group = await screen.findByRole('radiogroup', { name: 'Rules for' })
    await waitFor(() => expect(within(group).getAllByRole('radio')).toHaveLength(ruleScopes(many, []).length))
    expect(group.parentElement!.className).toBe('rules-scopes')
    expect(within(group).getByRole('radio', { name: /DeepSeek V4\.1 Flash \(OpenCode\)/ })).toBeTruthy()
    const css = readFileSync(join(import.meta.dirname, 'index.css'), 'utf8')
    expect(css).toMatch(/\.rules-scopes \.segments \{[^}]*flex-wrap: wrap/)
    expect(css).not.toMatch(/\.rules-scopes \.segments \{[^}]*overflow-x: auto/)
  })
  it('keeps the text when saving fails',async()=>{
    vi.mocked(api.saveStandingRules).mockRejectedValueOnce(new Error('Daemon offline'))
    await open();write('Be exact.');await click('Save rules')
    expect(screen.getByRole('alert').textContent).toBe('Daemon offline');expect(box().value).toBe('Be exact.')
  })
})

describe('Storage of captures',()=>{
  const audit:StorageAudit={captures:1200,textBytes:3_400_000,bookmarked:3,oldest:'2025-01-02T10:00:00Z',newest:'2026-12-02T10:00:00Z',apps:[{app:'Safari',captures:1000,textBytes:3_000_000},{app:'',captures:200,textBytes:400_000}],months:[],disk:[{name:'solum.db',bytes:9_000_000}],sound:{meetings:3,bytes:345_000_000,oldest:'2025-02-03T10:00:00Z'},trash:{records:2,bytes:5000},historyBytes:300}
  const plan={captures:40,textBytes:5000,before:'2026-09-29T10:00:00Z',kept:2,memoryPages:7,receipt:'r1'}
  it('removes nothing before the user has seen what goes and confirmed that same number of days',async()=>{
    vi.spyOn(api,'storage').mockResolvedValue(audit)
    vi.spyOn(api,'spaceUse').mockResolvedValue({uses:[{kind:'pictures',bytes:7_000_000}],room:null})
    vi.spyOn(api,'planCleanup').mockResolvedValue(plan)
    const clean=vi.spyOn(api,'cleanStorage').mockResolvedValue({...plan,freedBytes:2_000_000,filesLeft:1,stopped:false}), removed=vi.fn(async()=>{})
    render(<StoragePanel removed={removed}/>)
    expect(await screen.findByText(/Captures: 1,200, with 3.4 MB of text. Bookmarked: 3/)).toBeTruthy()
    screen.getByText(/Meetings with sound: 3, 345 MB. The oldest is from/)
    expect(await screen.findByText('Solum uses 7 MB on this disk.')).toBeTruthy()
    expect(within(screen.getByRole('list',{name:'Captures by app'})).getByText('Unknown app')).toBeTruthy()
    await click('Check');expect(screen.getByText(/This removes 40 captures from before Sep 29, 2026 for good/)).toBeTruthy();expect(clean).not.toHaveBeenCalled()
    const days=screen.getByRole('spinbutton');fireEvent.change(days,{target:{value:'30'}});expect(screen.queryByRole('button',{name:'Remove for good'})).toBeNull()
    for(const wrong of ['0','36501','1.5','']){fireEvent.change(days,{target:{value:wrong}});expect(button('Check').disabled).toBe(true)}
    fireEvent.change(days,{target:{value:'30'}});clean.mockRejectedValueOnce(new Error('Stale plan: the captures have changed since you checked.'))
    await click('Check');await click('Remove for good');expect(screen.getByRole('alert').textContent).toContain('Stale plan')
    expect(screen.queryByRole('button',{name:'Remove for good'})).toBeNull();expect(removed).not.toHaveBeenCalled()
    await click('Check');await click('Remove for good')
    expect(clean).toHaveBeenLastCalledWith(plan);expect(removed).toHaveBeenCalledOnce()
    expect(screen.getByText(/Removed captures: 40. The database is 2 MB smaller. Files that could not be removed yet: 1/)).toBeTruthy()
  })
  it('writes sizes in words people use',()=>{
    expect(formatBytes('en',0)).toBe('0 bytes');expect(formatBytes('en',1500)).toBe('1.5 kB');expect(formatBytes('en',2e13)).toBe('20 TB')
  })
})
