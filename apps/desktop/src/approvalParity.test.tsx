// @vitest-environment jsdom
import {cleanup,render,within,waitFor,fireEvent} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {TimelineConversation} from './components/TimelineConversation'
import {HomeView} from './components/HomeView'
import {homeConversationFixture,mockHome} from './homeTestFixture'
import {DEFAULT_SOLUM_SETTINGS} from '../../../packages/core/src/settings/settings'
import {api,type Bootstrap} from './api'
import {initializeI18n,translate} from './i18n'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
afterEach(()=>{cleanup();vi.restoreAllMocks();initializeI18n().setPreference('en')})
const models=[{id:'claude',name:'Claude',kind:'cli',available:true,note:''}] as Bootstrap['models']
const active={id:'active-fixture',message:'Active question',phase:'waiting' as const,modelId:'claude',startedAt:'2030-01-01',onDevice:false,waiting:{id:'call-fixture',server:{id:'fixture',name:'Fixture'},tool:'read',readOnly:true,input:{value:'invented'}}}
/** Sends it from the window, and the daemon has it as the running turn. */
async function askHere(daemon:ReturnType<typeof mockHome>,at:ReturnType<typeof within>,locale:'en'|'ko'='en') {
  daemon.ask.mockImplementation(async()=>{const {draft}=daemon.read();daemon.set({active,draft:{...draft,value:'',revision:draft.revision+1}});return new Promise(()=>{})})
  const field=at.getByRole('textbox') as HTMLTextAreaElement
  await waitFor(()=>expect(field.disabled).toBe(false))
  fireEvent.change(field,{target:{value:active.message}})
  await waitFor(()=>expect((at.getByRole('button',{name:translate(locale,'Ask')}) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.keyDown(field,{key:'Enter'})
}
for(const locale of ['en','ko'] as const)for(const quickAsk of [false,true])it('keeps exact cancel action on both active surfaces: '+locale+' quick='+quickAsk,async()=>{
  initializeI18n().setPreference(locale)
  const daemon=mockHome('key',{conversation:homeConversationFixture(),...(!quickAsk&&{active})})
  const cancel=vi.spyOn(api,'cancelHome').mockImplementation(async()=>{daemon.set({active:{...active,phase:'cancelling'}});return {}})
  const data={settings:DEFAULT_SOLUM_SETTINGS,workspaceKey:'key',workspaceDir:'/synthetic',models,homeModels:models,evaluatedDashboards:[],records:[],savedViews:[],memoryStatuses:[]} as unknown as Bootstrap
  const page=render(<><div data-testid="home"><HomeView data={data} refresh={async()=>{}} visible picked="" defaultModel="claude" selectModel={()=>{}}/></div>
    <div data-testid="overlay"><TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={models} modelDefault="claude" quickAsk={quickAsk}/></div></>)
  const home=within(page.getByTestId('home')),overlay=within(page.getByTestId('overlay'))
  // Quick Ask has nothing but what was asked in it, and not the question again.
  if(quickAsk)await askHere(daemon,overlay,locale)
  // wait for the same pending turn to appear in both views.
  await home.findByText('Active question')
  if(quickAsk)expect(overlay.queryByText('Active question',{selector:'.message-user'})).toBeNull()
  else await overlay.findByText('Active question')
  const cancelText=translate(locale,'Cancel')
  expect(home.getByRole('button',{name:cancelText})).toBeTruthy()
  expect(await overlay.findByRole('group',{name:translate(locale,'Allow this call?')})).toBeTruthy()
  expect(page.getByTestId('overlay').querySelector('[data-timeline-conversation]')?.getAttribute('data-has-exchange')).toBe('true')
  fireEvent.click(overlay.getByRole('button',{name:cancelText}))
  await waitFor(()=>expect(cancel).toHaveBeenCalledExactlyOnceWith('active-fixture'))
  await waitFor(()=>expect((overlay.getByRole('button',{name:translate(locale,'Stop')}) as HTMLButtonElement).disabled).toBe(true))
  expect(daemon.ask).toHaveBeenCalledTimes(quickAsk?1:0)
})
it('preserves an unconstrained empty quick composer but reserves a separate scrollable exchange viewport when active',async()=>{
  const daemon=mockHome('key')
  const page=render(<TimelineConversation workspaceKey="key" onExpandHome={()=>{}} nativeOverlay={false} beforeClose={{current:undefined}} modelChoices={models} modelDefault="claude" quickAsk/>)
  const section=page.container.querySelector('[data-timeline-conversation]')!
  await waitFor(()=>expect((page.getByRole('textbox',{name:'Message Solum'}) as HTMLTextAreaElement).disabled).toBe(false))
  expect(section.hasAttribute('data-has-exchange')).toBe(false)
  await askHere(daemon,within(page.container))
  await waitFor(()=>expect(section.getAttribute('data-has-exchange')).toBe('true'),{timeout:3000})
  expect(within(page.getByRole('log')).getByRole('group',{name:'Allow this call?'})).toBeTruthy()
  // CSS source contract, not a pixel/layout test: both panes retain scrolling
  // and the active Quick Ask composer cannot consume the entire flex height.
  const css=readFileSync(join(import.meta.dirname,'index.css'),'utf8')
  expect(css).toMatch(/\.timeline-conversation-log\s*\{[^}]*min-height:0;[^}]*overflow:auto/)
  expect(css).toMatch(/\.timeline-conversation-compose\s*\{[^}]*min-height:0;[^}]*overflow:auto/)
  expect(css).toMatch(/\.timeline-conversation:not\(\[data-has-exchange\]\) \.timeline-conversation-log\s*\{[^}]*display:none/)
  expect(css).toMatch(/\[data-has-exchange\].*?\.timeline-conversation-compose\s*\{[^}]*max-height:calc\(var\(--overlay-limit, 580px\) \* \.55\)/)
})
