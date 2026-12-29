// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, SkillPreview, SkillsState } from './api'
import { ExtensionsSection } from './components/Extensions'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const COMMIT = 'a'.repeat(40), source = {type:'github' as const,ref:'me/tools',path:'skills/pdf',commit:COMMIT}
const folders:SkillsState['folders'] = [{id:'agents',path:'/home/me/.agents/skills',clis:['Codex','Cursor'],chosen:true},{id:'claude',path:'/home/me/.claude/skills',clis:['Claude Code','Cursor'],chosen:true}]
const empty:SkillsState = {folders,items:[],found:[]}
const item:SkillsState['items'][number] = {id:'s1',name:'pdf',description:'Reads PDF files.',source,addedAt:'2026-12-01T00:00:00Z',leaving:false,notes:[],places:[{folder:'agents',path:'/home/me/.agents/skills/pdf',state:'ok'},{folder:'claude',path:'/home/me/.claude/skills/pdf',state:'absent'}]}
const about:NonNullable<SkillPreview['about']> = {name:'pdf',description:'Reads PDF files.',text:'---\nname: pdf\n---\nRead it.',rights:[{name:'allowed-tools',value:'Bash(pdftotext:*)'}],others:[{name:'license',value:'MIT'}],commands:['git status'],secrets:['notes/keys.md'],hosts:['docs.example'],orders:[{file:'SKILL.md',words:'ignore all previous instructions'}],hidden:true,loose:true,long:true,more:['.claude-plugin/plugin.json'],inner:['more/SKILL.md'],bytes:2048,digest:'x',
  files:[{path:'SKILL.md',size:100,executable:false,program:false},{path:'scripts/go.sh',size:20,executable:true,program:true,text:'echo hi'},{path:'logo.png',size:1928,executable:false,program:false}]}
const add = (folder:'agents'|'claude',more={}):SkillPreview['changes'][number] => ({folder,path:`/home/me/.${folder}/skills/pdf`,clis:[],change:'add',notes:[],...more})
const preview = (more:Partial<SkillPreview>={}):SkillPreview => ({action:'install',name:'pdf',source,about,changes:[add('agents'),add('claude')],notes:[],digest:'d1',...more})
const api = {extensions:vi.fn(),skills:vi.fn(),findSkills:vi.fn(),lookAtSkill:vi.fn(),previewSkill:vi.fn(),applySkill:vi.fn(),checkSkill:vi.fn(),takeSkill:vi.fn(),releaseSkill:vi.fn()}
const click = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('button',{name})) })
const box = (name:string|RegExp) => act(async()=>{ fireEvent.click(screen.getByRole('checkbox',{name})) })
async function show(state=empty) {
  api.extensions.mockResolvedValue({state:{clis:[],items:[],found:[],choices:{sync:true,out:[]}}}); api.skills.mockResolvedValue({state})
  render(<WorkspaceApi value={api as unknown as Api}><ExtensionsSection chatChanged={()=>{}}/></WorkspaceApi>)
  fireEvent.click(screen.getByRole('radio',{name:'Skills'})); await screen.findByRole('radiogroup',{name:'Skills'})
}
async function look(text:string) { fireEvent.click(screen.getByRole('radio',{name:'Add'})); fireEvent.change(screen.getByLabelText('Address on GitHub, or a folder on this computer'),{target:{value:text}}); await click('Continue') }

beforeEach(()=>{ act(()=>initializeI18n().setPreference('en')) })
afterEach(()=>{ cleanup(); vi.resetAllMocks() })

it('lets the user choose a skill, read all of it, and writes it only after a yes',async()=>{
  await show(); screen.getByText(/own chat does not use skills yet/)
  api.findSkills.mockResolvedValue({found:{source:{...source,path:''},paths:['skills/pdf','skills/web']}}); api.lookAtSkill.mockResolvedValue({skill:'k1'}); api.previewSkill.mockResolvedValue({preview:preview()})
  await look(' https://github.com/me/tools ')
  expect(api.findSkills).toHaveBeenCalledWith('https://github.com/me/tools'); expect(api.lookAtSkill).not.toHaveBeenCalled()
  expect(document.activeElement!.textContent).toContain('There are several skills.')
  await click('Choose skills/pdf')
  expect(api.lookAtSkill).toHaveBeenCalledWith(source); expect(api.previewSkill).toHaveBeenLastCalledWith({action:'install',skill:'k1',folders:['agents','claude']})
  const heading = await screen.findByRole('heading',{name:'Install the skill pdf?'}); await waitFor(()=>expect(document.activeElement).toBe(heading))
  for (const text of [/does it with your rights/,'allowed-tools: Bash(pdftotext:*)','git status','docs.example','license: MIT',/more of it than a skill.*plugin\.json/,/more skills inside.*more\/SKILL\.md/,/letters in it that cannot be seen/,/colon without quotes/,/a key or a password in these files.*: notes\/keys\.md/,/longer than the 1024/,'SKILL.md: ignore all previous instructions',/is not safe for that reason/,'Program, can be started','echo hi','3 files, 2 kB','Read by Codex, Cursor']) screen.getByText(text)
  expect(screen.getByLabelText('SKILL.md').textContent).toBe(about.text)
  expect((screen.getByRole('link') as HTMLAnchorElement).href).toBe(`https://github.com/me/tools/tree/${COMMIT}/skills/pdf`)
  // Each change of the folders is looked at anew.
  api.previewSkill.mockResolvedValue({preview:preview({digest:'d2',changes:[add('agents')]})}); await box('/home/me/.claude/skills/pdf')
  expect(api.previewSkill).toHaveBeenLastCalledWith({action:'install',skill:'k1',folders:['agents']}); expect(api.applySkill).not.toHaveBeenCalled()
  // Solum was started again meanwhile and has forgotten it, so it is fetched once more.
  api.applySkill.mockRejectedValueOnce(Object.assign(new Error('Stale preview'),{status:409})); await click('Write it')
  expect(screen.queryByRole('button',{name:'Write it'})).toBeNull()
  api.lookAtSkill.mockResolvedValue({skill:'k2'}); api.previewSkill.mockResolvedValue({preview:preview({digest:'d3',changes:[add('agents')]})}); await click('Look again')
  api.applySkill.mockResolvedValue({results:[{folder:'agents',path:'/home/me/.agents/skills/pdf',ok:true,copy:'/ws/skill-copies/pdf'},{folder:'claude',path:'/c',ok:false,problem:{message:'Disk full'}}],state:{...empty,items:[item]}}); await click('Write it')
  expect(api.applySkill).toHaveBeenLastCalledWith({action:'install',skill:'k2',folders:['agents']},'d3')
  const status = screen.getAllByRole('status')[0].textContent; expect(status).toContain('Done: /home/me/.agents/skills/pdf'); expect(status).toContain('Disk full'); expect(status).toContain('What was there before: /ws/skill-copies/pdf')
  screen.getByRole('article',{name:'pdf'})
})

it('goes on with a single skill at once, and only the answer to the last question counts',async()=>{
  await show({...empty,folders:[folders[0],{...folders[1],chosen:false}]})
  api.findSkills.mockResolvedValue({found:{source:{type:'folder',ref:'/mine',path:''},paths:['']}}); api.lookAtSkill.mockResolvedValue({skill:'k1'}); api.previewSkill.mockResolvedValue({preview:preview({changes:[add('agents')]})})
  await look('/mine'); expect(api.lookAtSkill).toHaveBeenCalledWith({type:'folder',ref:'/mine',path:''}); await screen.findByRole('heading',{name:'Install the skill pdf?'})
  const answers:((value:unknown)=>void)[] = []; api.previewSkill.mockImplementation(()=>new Promise(resolve=>answers.push(resolve)))
  await box('/home/me/.claude/skills/pdf'); await box('/home/me/.agents/skills/pdf')
  expect((screen.getByRole('button',{name:'Write it'}) as HTMLButtonElement).disabled).toBe(true)
  await act(async()=>{ answers[1]({preview:preview({digest:'last',changes:[add('claude')]})}) }); await act(async()=>{ answers[0]({preview:preview({digest:'first'})}) })
  api.applySkill.mockResolvedValue({results:[],state:empty}); await click('Write it')
  expect(api.applySkill).toHaveBeenCalledWith({action:'install',skill:'k1',folders:['claude']},'last')
})

it('asks before it replaces or removes what somebody else has made',async()=>{
  const places:typeof item.places = [{folder:'agents',path:'/a/pdf',state:'changed'},{folder:'claude',path:'/c/pdf',state:'taken'}]
  await show({...empty,items:[{...item,places}]})
  const card = within(screen.getByRole('article',{name:'pdf'})); card.getByText('Somebody else has changed /a/pdf.'); card.getByText('Name in use')
  const theirs = add('claude',{change:'none',canAllow:true,problem:{message:'Another one.'},differences:[{path:'SKILL.md',change:'changed',lines:[null,['-','Mine'],['+','Yours']]},{path:'a.png',change:'removed'},{path:'.env',change:'removed',secret:true}]})
  api.previewSkill.mockResolvedValue({preview:preview({action:'write',changes:[theirs]})}); await click('Add: /c/pdf')
  expect(api.previewSkill).toHaveBeenLastCalledWith({action:'write',id:'s1',folders:['claude']})
  screen.getByText('Another one.'); screen.getByText('- Mine'); screen.getByText('+ Yours'); screen.getByText('There is nothing to do.'); screen.getByText('It is a file for secrets, so it is not shown here.'); expect(screen.queryByRole('button',{name:'Write it'})).toBeNull()
  api.previewSkill.mockResolvedValue({preview:preview({action:'write',digest:'d9',changes:[{...theirs,change:'replace',problem:undefined,canAllow:undefined}]})}); await box('Replace what is there, and keep a copy')
  expect(api.previewSkill).toHaveBeenLastCalledWith({action:'write',id:'s1',folders:['claude'],over:['claude']}); screen.getByText('To be replaced')
  await click('Cancel'); expect(document.activeElement).toBe(screen.getByRole('heading',{name:'Extensions'}))
  api.releaseSkill.mockResolvedValue({state:{...empty,items:[item]}}); await click('Leave it as it is: /a/pdf'); expect(api.releaseSkill).toHaveBeenCalledWith('s1','agents')
  api.previewSkill.mockResolvedValue({preview:preview({action:'remove',about:undefined,changes:[add('agents',{change:'none',canAllow:true,notes:[{message:'It stays.'}]})]})}); await click('Remove: pdf')
  await screen.findByRole('heading',{name:'Remove the skill pdf?'}); screen.getByText('It stays.'); screen.getByText('Only the list in Solum changes, and no folder.')
  api.applySkill.mockResolvedValue({results:[],state:empty}); await click('Remove'); expect(api.applySkill).toHaveBeenLastCalledWith({action:'remove',id:'s1'},'d1'); screen.getByText('No skills installed yet')
})

it('looks for an update only when asked, shows what is new, and offers what the CLIs have',async()=>{
  await show({...empty,items:[item],found:[{path:'/x/web',name:'web',description:'Webs.',also:['/y/web'],clis:['Codex']},{path:'/x/odd',name:'odd',also:[],clis:[],problem:{message:'No top.'}}]})
  expect(api.checkSkill).not.toHaveBeenCalled()
  api.checkSkill.mockResolvedValueOnce({skill:null}); await click('Look for an update: pdf'); expect(document.activeElement).toBe(screen.getByText('There is nothing newer.'))
  api.checkSkill.mockResolvedValue({skill:'k5'}); api.previewSkill.mockResolvedValue({preview:preview({action:'update',differences:[{path:'SKILL.md',change:'changed',lines:[['+','More']]}],changes:[add('agents',{change:'replace'})]})}); await click('Look for an update: pdf')
  // What is special about it stands in front, and only its files are folded.
  expect(screen.getByText('git status').closest('details')).toBeNull(); expect(screen.getByLabelText('SKILL.md').closest('details')!.open).toBe(false)
  expect(api.previewSkill).toHaveBeenLastCalledWith({action:'update',id:'s1',skill:'k5'}); await screen.findByRole('heading',{name:'Update the skill pdf?'}); screen.getByText('+ More')
  await click('Cancel')
  screen.getByText('No top.'); screen.getByText('/y/web'); expect(screen.queryByRole('button',{name:'Take it in: odd'})).toBeNull()
  api.takeSkill.mockResolvedValue({state:empty}); await click('Take it in: web'); expect(api.takeSkill).toHaveBeenCalledWith('/x/web')
})
